import { Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, OmitType, PartialType } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { IsIn, IsOptional, IsString, IsTimeZone, IsUrl, Length, Matches, MaxLength, ValidateIf } from 'class-validator';
import { AuditService } from '../audit/audit.service.js';
import { CurrentActor, RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type Actor, type AppRequest, type Page } from '../common/http.js';
import { encryptSecret } from '../common/secrets.js';
import { presentTimeZone } from '../common/time-zone.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Db, type Tx } from '../db/db.service.js';

// Internal hosts such as http://localhost:4200 are normal test targets.
const HTTP_URL = { protocols: ['http', 'https'], require_protocol: true, require_tld: false };

export class CreateProject {
  /** Short code used in test case and defect numbers, e.g. BURGER. */
  @Matches(/^[A-Z][A-Z0-9]{1,9}$/, { message: 'key must be 2 to 10 capital letters or digits, starting with a letter' })
  key: string;

  @IsString() @Length(1, 120) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;

  @IsOptional() @IsString() @MaxLength(4000)
  description?: string;

  @IsOptional() @IsUrl(HTTP_URL)
  applicationUrl?: string | null;
}

export class UpdateProject extends PartialType(OmitType(CreateProject, ['key'] as const)) {
  @IsOptional() @IsIn(['active', 'archived'])
  status?: string;

  @IsOptional() @IsTimeZone()
  timezone?: string;
}

export class ProjectView {
  id: string;
  key: string;
  name: string;
  description: string;
  applicationUrl: string | null;
  status: string;
  timezone: string;
  memberCount: number;
  environmentCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export class ProjectQuery extends PageQuery {
  @IsOptional() @IsIn(['active', 'archived'])
  status?: string;
}

export class CreateEnvironment {
  @IsString() @Length(1, 60) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;

  @IsIn(['development', 'testing', 'staging', 'production'])
  kind: string;

  @IsUrl(HTTP_URL)
  baseUrl: string;

  @IsOptional() @IsUrl(HTTP_URL)
  loginUrl?: string | null;

  @IsOptional() @IsString() @MaxLength(254)
  authUsername?: string | null;

  /** Write-only. Send null to remove a stored password. */
  @ValidateIf((_, value) => value !== undefined && value !== null) @IsString() @Length(1, 1000)
  authPassword?: string | null;
}

export class UpdateEnvironment extends PartialType(CreateEnvironment) {}

export class EnvironmentView {
  id: string;
  name: string;
  kind: string;
  baseUrl: string;
  loginUrl: string | null;
  authUsername: string | null;
  /** Whether a password is stored. The value itself is never returned. */
  hasPassword: boolean;
  updatedAt: Date;
}

export class MemberView {
  userId: string;
  displayName: string;
  email: string;
  role: string;
  isActive: boolean;
}

const PROJECT = `SELECT p.id, p.key, p.name, p.description, p.application_url AS "applicationUrl", p.status, s.timezone,
  (SELECT count(*)::int FROM project_members m WHERE m.project_id = p.id) AS "memberCount",
  (SELECT count(*)::int FROM environments e WHERE e.project_id = p.id) AS "environmentCount",
  p.created_at AS "createdAt", p.updated_at AS "updatedAt"
  FROM projects p JOIN project_settings s ON s.project_id = p.id`;
const ENVIRONMENT = `id, name, kind, base_url AS "baseUrl", login_url AS "loginUrl", auth_username AS "authUsername",
  auth_password_enc IS NOT NULL AS "hasPassword", updated_at AS "updatedAt"`;

@ApiTags('Projects') @ApiBearerAuth()
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Projects the user can access. Isolation is applied by the database. */
  @Get() @RequirePermission('project.view')
  list(@CurrentActor() actor: Actor, @Query() q: ProjectQuery): Promise<Page<ProjectView>> {
    return this.db.as(actor.id, async (tx) => {
      const where = `($1::text IS NULL OR p.status = $1) AND ($2::text IS NULL OR p.name ILIKE $2 OR p.key ILIKE $2)`;
      const args = [q.status ?? null, likePattern(q.search)];
      const count = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM projects p WHERE ${where}`, args);
      const { rows } = await tx.query<ProjectView>(
        `${PROJECT} WHERE ${where} ORDER BY lower(p.name) LIMIT $3 OFFSET $4`, [...args, q.pageSize, (q.page - 1) * q.pageSize]);
      return { items: rows, total: count.rows[0]!.n, page: q.page, pageSize: q.pageSize };
    });
  }

  @Get(':id') @RequirePermission('project.view')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string): Promise<ProjectView> {
    return this.db.as(actor.id, (tx) => this.load(tx, id));
  }

  @Post() @RequirePermission('project.manage')
  create(@Req() req: AppRequest, @Body() body: CreateProject): Promise<ProjectView> {
    return this.db.as(req.actor.id, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO projects (key, name, description, application_url, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [body.key, body.name.trim(), body.description ?? '', body.applicationUrl ?? null, req.actor.id]);
      const id = rows[0]!.id;
      await tx.query('INSERT INTO project_settings (project_id) VALUES ($1)', [id]);
      await this.audit.record(tx, req, {
        action: 'project.created', entityType: 'project', entityId: id, projectId: id, details: { ...body },
      });
      return this.load(tx, id);
    });
  }

  @Patch(':id') @RequirePermission('project.manage')
  update(@Req() req: AppRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateProject): Promise<ProjectView> {
    return this.db.as(req.actor.id, async (tx) => {
      await this.load(tx, id);
      await tx.query(
        `UPDATE projects SET name = coalesce($2, name), description = coalesce($3, description),
           application_url = CASE WHEN $4 THEN $5 ELSE application_url END, status = coalesce($6, status) WHERE id = $1`,
        [id, body.name?.trim() ?? null, body.description ?? null, body.applicationUrl !== undefined, body.applicationUrl ?? null, body.status ?? null]);
      if (body.timezone) await tx.query('UPDATE project_settings SET timezone = $2 WHERE project_id = $1', [id, presentTimeZone(body.timezone)]);
      await this.audit.record(tx, req, {
        action: 'project.updated', entityType: 'project', entityId: id, projectId: id, details: { ...body },
      });
      return this.load(tx, id);
    });
  }

  @Get(':id/members') @RequirePermission('project.view')
  members(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string): Promise<MemberView[]> {
    return this.db.as(actor.id, async (tx) => {
      await this.load(tx, id);
      const { rows } = await tx.query<MemberView>(
        `SELECT u.id AS "userId", u.display_name AS "displayName", u.email, u.role_key AS role, u.is_active AS "isActive"
         FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = $1 ORDER BY lower(u.display_name)`, [id]);
      return rows;
    });
  }

  @Put(':id/members/:userId') @HttpCode(204) @RequirePermission('member.manage')
  addMember(@Req() req: AppRequest, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string): Promise<void> {
    return this.db.as(req.actor.id, async (tx) => {
      await this.load(tx, id);
      const { rowCount } = await tx.query(
        'INSERT INTO project_members (project_id, user_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, userId, req.actor.id]);
      if (rowCount) await this.auditMember(tx, req, 'member.added', id, userId);
    });
  }

  @Delete(':id/members/:userId') @HttpCode(204) @RequirePermission('member.manage')
  removeMember(@Req() req: AppRequest, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string): Promise<void> {
    return this.db.as(req.actor.id, async (tx) => {
      const { rowCount } = await tx.query('DELETE FROM project_members WHERE project_id = $1 AND user_id = $2', [id, userId]);
      if (!rowCount) throw new NotFoundException('Member not found.');
      await this.auditMember(tx, req, 'member.removed', id, userId);
    });
  }

  @Get(':id/environments') @RequirePermission('project.view')
  environments(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string): Promise<EnvironmentView[]> {
    return this.db.as(actor.id, async (tx) => {
      await this.load(tx, id);
      const { rows } = await tx.query<EnvironmentView>(
        `SELECT ${ENVIRONMENT} FROM environments WHERE project_id = $1 ORDER BY lower(name)`, [id]);
      return rows;
    });
  }

  @Post(':id/environments') @RequirePermission('environment.manage')
  createEnvironment(@Req() req: AppRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: CreateEnvironment): Promise<EnvironmentView> {
    return this.db.as(req.actor.id, async (tx) => {
      await this.load(tx, id);
      const envId = randomUUID();
      const { rows } = await tx.query<EnvironmentView>(
        `INSERT INTO environments (id, project_id, name, kind, base_url, login_url, auth_username, auth_password_enc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${ENVIRONMENT}`,
        [envId, id, body.name.trim(), body.kind, body.baseUrl, body.loginUrl ?? null, body.authUsername ?? null, this.seal(envId, body.authPassword)]);
      await this.auditEnvironment(tx, req, 'environment.created', id, envId, body);
      return rows[0]!;
    });
  }

  @Patch(':id/environments/:envId') @RequirePermission('environment.manage')
  updateEnvironment(
    @Req() req: AppRequest, @Param('id', ParseUUIDPipe) id: string,
    @Param('envId', ParseUUIDPipe) envId: string, @Body() body: UpdateEnvironment,
  ): Promise<EnvironmentView> {
    return this.db.as(req.actor.id, async (tx) => {
      const { rows } = await tx.query<EnvironmentView>(
        `UPDATE environments SET name = coalesce($3, name), kind = coalesce($4, kind), base_url = coalesce($5, base_url),
           login_url = CASE WHEN $6 THEN $7 ELSE login_url END,
           auth_username = CASE WHEN $8 THEN $9 ELSE auth_username END,
           auth_password_enc = CASE WHEN $10 THEN $11 ELSE auth_password_enc END
         WHERE id = $1 AND project_id = $2 RETURNING ${ENVIRONMENT}`,
        [envId, id, body.name?.trim() ?? null, body.kind ?? null, body.baseUrl ?? null,
          body.loginUrl !== undefined, body.loginUrl ?? null, body.authUsername !== undefined, body.authUsername ?? null,
          body.authPassword !== undefined, this.seal(envId, body.authPassword)]);
      if (!rows[0]) throw new NotFoundException('Environment not found.');
      await this.auditEnvironment(tx, req, 'environment.updated', id, envId, body);
      return rows[0];
    });
  }

  @Delete(':id/environments/:envId') @HttpCode(204) @RequirePermission('environment.manage')
  deleteEnvironment(@Req() req: AppRequest, @Param('id', ParseUUIDPipe) id: string, @Param('envId', ParseUUIDPipe) envId: string): Promise<void> {
    return this.db.as(req.actor.id, async (tx) => {
      const { rows } = await tx.query<{ name: string }>(
        'DELETE FROM environments WHERE id = $1 AND project_id = $2 RETURNING name', [envId, id]);
      if (!rows[0]) throw new NotFoundException('Environment not found.');
      await this.auditEnvironment(tx, req, 'environment.deleted', id, envId, rows[0]);
    });
  }

  /** A project the user cannot access looks exactly like one that does not exist. */
  private async load(tx: Tx, id: string): Promise<ProjectView> {
    const { rows } = await tx.query<ProjectView>(`${PROJECT} WHERE p.id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException('Project not found.');
    return rows[0];
  }

  private seal(envId: string, password?: string | null): Buffer | null {
    return password ? encryptSecret(password, this.config.encryptionKey, `environment:${envId}`) : null;
  }

  private auditMember(tx: Tx, req: AppRequest, action: string, projectId: string, userId: string): Promise<void> {
    return this.audit.record(tx, req, { action, entityType: 'user', entityId: userId, projectId });
  }

  private auditEnvironment(tx: Tx, req: AppRequest, action: string, projectId: string, entityId: string, body: Partial<CreateEnvironment>): Promise<void> {
    const { authPassword, ...rest } = body;
    const details = { ...rest, ...(authPassword === undefined ? {} : { passwordChanged: true }) };
    return this.audit.record(tx, req, { action, entityType: 'environment', entityId, projectId, details });
  }
}
