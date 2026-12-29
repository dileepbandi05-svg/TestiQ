import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsObject, IsString, Length } from 'class-validator';
import { AuditService } from '../audit/audit.service.js';
import { EditorRegistration } from '../auth/auth.guard.js';
import { KeycloakAdmin } from '../auth/keycloak-admin.js';
import type { AppRequest } from '../common/http.js';
import { Db } from '../db/db.service.js';
import { found } from '../qa/project-scope.js';

export class RegisterEditor {
  /** e.g. Visual Studio Code or VSCodium */
  @IsString() @Length(1, 80)
  editor: string;
  @IsString() @Length(1, 40)
  editorVersion: string;
  @IsString() @Length(1, 40)
  extensionVersion: string;
  @IsString() @Length(1, 100)
  deviceName: string;
  @IsString() @Length(1, 40)
  platform: string;
}
export class RegisterAgent {
  @IsString() @Length(1, 40)
  version: string;
  /** What the environment check found, e.g. versions and installed browsers. */
  @IsObject()
  capabilities: Record<string, unknown>;
}
export class EditorView {
  id: string; userName: string; editor: string; editorVersion: string; extensionVersion: string; deviceName: string; platform: string;
  createdAt: Date; lastSeenAt: Date; revokedAt: Date | null; agentVersion: string | null; agentSeenAt: Date | null; current: boolean;
}

/** Editors sign in with their own Keycloak client and must register before they can do anything else. */
@ApiTags('Editors') @ApiBearerAuth()
@Controller('editors')
export class EditorsController {
  constructor(private readonly db: Db, private readonly audit: AuditService, private readonly keycloak: KeycloakAdmin) {}

  @Post() @HttpCode(200) @EditorRegistration()
  register(@Req() req: AppRequest, @Body() body: RegisterEditor): Promise<{ id: string }> {
    const session = editorSession(req);
    return this.db.as(req.actor.id, async (tx) => {
      const { rows } = await tx.query<{ id: string; created: boolean }>(
        `INSERT INTO editor_integrations (user_id, session_id, editor, editor_version, extension_version, device_name, platform) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (session_id) DO UPDATE SET editor_version = excluded.editor_version, extension_version = excluded.extension_version, last_seen_at = now()
         RETURNING id, xmax = 0 AS created`,
        [req.actor.id, session, body.editor, body.editorVersion, body.extensionVersion, body.deviceName, body.platform]);
      if (rows[0]!.created) await this.audit.record(tx, req, { action: 'editor.connected', entityType: 'editor', entityId: rows[0]!.id, details: { editor: body.editor, device: body.deviceName } });
      return { id: rows[0]!.id };
    });
  }

  /** The caller's local agent, after pairing and each environment check. */
  @Put('agent')
  agent(@Req() req: AppRequest, @Body() body: RegisterAgent): Promise<{ id: string }> {
    const session = editorSession(req);
    return this.db.as(req.actor.id, async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO local_agents (editor_id, version, capabilities) SELECT id, $2, $3 FROM editor_integrations WHERE session_id = $1
       ON CONFLICT (editor_id) DO UPDATE SET version = excluded.version, capabilities = excluded.capabilities, last_seen_at = now() RETURNING id`,
      [session, body.version, JSON.stringify(body.capabilities)])).rows[0]!);
  }

  /** The caller's editors, or everyone's for an Admin Tester. */
  @Get()
  list(@Req() req: AppRequest): Promise<EditorView[]> {
    return this.db.as(req.actor.id, async (tx) => (await tx.query<EditorView>(
      `SELECT e.id, u.display_name AS "userName", e.editor, e.editor_version AS "editorVersion", e.extension_version AS "extensionVersion", e.device_name AS "deviceName", e.platform,
         e.created_at AS "createdAt", e.last_seen_at AS "lastSeenAt", e.revoked_at AS "revokedAt", a.version AS "agentVersion", a.last_seen_at AS "agentSeenAt",
         e.session_id IS NOT DISTINCT FROM $1 AS current
       FROM editor_integrations e JOIN users u ON u.id = e.user_id LEFT JOIN local_agents a ON a.editor_id = e.id
       ORDER BY e.revoked_at IS NOT NULL, e.last_seen_at DESC, e.id LIMIT 200`, [req.actor.editorSession ?? null])).rows);
  }

  /** Disconnects an editor at once and ends its sign-in. */
  @Delete(':id') @HttpCode(204)
  async revoke(@Req() req: AppRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const session = await this.db.as(req.actor.id, async (tx) => {
      const editor = found((await tx.query<{ session_id: string; device_name: string }>(
        'UPDATE editor_integrations SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING session_id, device_name', [id])).rows[0], 'Connected editor');
      await this.audit.record(tx, req, { action: 'editor.disconnected', entityType: 'editor', entityId: id, details: { device: editor.device_name } });
      return editor.session_id;
    });
    await this.keycloak.endSession(session);
  }
}

function editorSession(req: AppRequest): string {
  if (!req.actor.editorSession) throw new BadRequestException('Only an editor that signed in itself can do this.');
  return req.actor.editorSession;
}
