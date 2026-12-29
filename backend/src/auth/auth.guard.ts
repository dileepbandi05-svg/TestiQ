import {
  CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { AuditService } from '../audit/audit.service.js';
import type { Actor, AppRequest } from '../common/http.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Db } from '../db/db.service.js';

const PUBLIC = 'qorvex:public';
const PERMISSION = 'qorvex:permission';
const EDITOR_REGISTRATION = 'qorvex:editor-registration';
/** The sign-in client of editor extensions. */
export const EDITOR_CLIENT = 'qorvex-editor';

/** Opts a route out of authentication. Everything else requires a valid token. */
export const Public = () => SetMetadata(PUBLIC, true);
/** Requires a permission of the signed-in user's role. The database enforces the same rule again. */
export const RequirePermission = (permission: string) => SetMetadata(PERMISSION, permission);
/** The one route an editor may call before it is registered. */
export const EditorRegistration = () => SetMetadata(EDITOR_REGISTRATION, true);
export const CurrentActor = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Actor => ctx.switchToHttp().getRequest<AppRequest>().actor);

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly keys: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly reflector: Reflector,
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {
    this.keys = createRemoteJWKSet(
      new URL(`${config.keycloakUrl}/realms/${config.keycloakRealm}/protocol/openid-connect/certs`));
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const { user, editorSession } = await this.authenticate(req.headers.authorization, this.reflector.getAllAndOverride<boolean>(EDITOR_REGISTRATION, targets));
    req.actor = {
      id: user.id, email: user.email, displayName: user.display_name, role: user.role_key, permissions: user.permissions, editorSession,
    };

    const needed = this.reflector.getAllAndOverride<string>(PERMISSION, targets);
    if (needed && !user.permissions.includes(needed)) {
      await this.audit.denied(req, needed);
      throw new ForbiddenException('Your role does not allow this action.');
    }
    return true;
  }

  /** Checks a bearer header and returns the active user it belongs to, with the token's expiry. */
  async authenticate(header?: string, registering = false) {
    const { subject, expiresAt, editorSession } = await this.verify(header);
    const user = await this.db.resolveUser(subject);
    if (!user) throw new ForbiddenException('This account has no access to TestiQ. Ask an Admin Tester to add it.');
    if (!user.is_active) throw new ForbiddenException('This account is deactivated.');
    if (editorSession) await this.requireConnected(user.id, editorSession, registering);
    return { user, expiresAt, editorSession };
  }

  /** Editors can be disconnected one by one, so their tokens also need a registration that is not revoked. */
  private async requireConnected(userId: string, session: string, registering: boolean): Promise<void> {
    const editor = await this.db.as(userId, async (tx) => {
      const { rows } = await tx.query<{ revoked: boolean }>('SELECT revoked_at IS NOT NULL AS revoked FROM editor_integrations WHERE session_id = $1', [session]);
      if (rows[0]) await tx.query(`UPDATE editor_integrations SET last_seen_at = now() WHERE session_id = $1 AND revoked_at IS NULL AND last_seen_at < now() - interval '1 minute'`, [session]);
      return rows[0];
    });
    if (editor?.revoked) throw new UnauthorizedException('This editor was disconnected. Connect it again.');
    if (!editor && !registering) throw new ForbiddenException('This editor is not registered.');
  }

  private async verify(header?: string): Promise<{ subject: string; expiresAt: number; editorSession?: string }> {
    const token = /^Bearer (\S+)$/.exec(header ?? '')?.[1];
    if (!token) throw new UnauthorizedException('Sign in to continue.');
    try {
      const { payload } = await jwtVerify(token, this.keys, {
        issuer: this.config.issuer, audience: 'qorvex-api', algorithms: ['RS256'], requiredClaims: ['sub', 'exp'],
      });
      const editor = payload['azp'] === EDITOR_CLIENT;
      if (editor && typeof payload['sid'] !== 'string') throw new UnauthorizedException('Your session has expired. Sign in again.');
      return { subject: payload.sub!, expiresAt: payload.exp! * 1000, ...(editor && { editorSession: payload['sid'] as string }) };
    } catch (error) {
      // Key-service outages are our failure, not a bad token.
      if (error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout)) {
        throw new UnauthorizedException('Your session has expired. Sign in again.');
      }
      throw error;
    }
  }
}
