import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, OmitType, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { AuditService } from '../audit/audit.service.js';
import { CurrentActor, RequirePermission } from '../auth/auth.guard.js';
import { KeycloakAdmin } from '../auth/keycloak-admin.js';
import { likePattern, PageQuery, type Actor, type AppRequest, type Page } from '../common/http.js';
import { Db, type Tx } from '../db/db.service.js';

const ROLES = ['admin_tester', 'senior_tester', 'junior_tester'];

export class CreateUser {
  @IsEmail() @MaxLength(254)
  email: string;

  @IsString() @Length(1, 120)
  displayName: string;

  @IsIn(ROLES)
  role: string;

  /** Must be changed at first sign-in. Stored only by Keycloak, as a hash. */
  @IsString() @Length(12, 128)
  temporaryPassword: string;
}

export class UpdateUser extends PartialType(OmitType(CreateUser, ['email'] as const)) {
  @IsOptional() @IsBoolean()
  isActive?: boolean;
}

export class UserView {
  id: string;
  email: string;
  displayName: string;
  role: string;
  isActive: boolean;
  createdAt: Date;
}

const COLUMNS = `id, email, display_name AS "displayName", role_key AS role, is_active AS "isActive", created_at AS "createdAt"`;

@ApiTags('Users') @ApiBearerAuth()
@Controller()
export class UsersController {
  constructor(
    private readonly db: Db,
    private readonly keycloak: KeycloakAdmin,
    private readonly audit: AuditService,
  ) {}

  /** The signed-in user with the permissions of their role. */
  @Get('me')
  me(@CurrentActor() { editorSession: _, ...actor }: Actor): Actor {
    return actor;
  }

  @Get('users') @RequirePermission('user.view')
  list(@CurrentActor() actor: Actor, @Query() q: PageQuery): Promise<Page<UserView>> {
    return this.db.as(actor.id, async (tx) => {
      const where = `($1::text IS NULL OR display_name ILIKE $1 OR email ILIKE $1)`;
      const pattern = likePattern(q.search);
      const count = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE ${where}`, [pattern]);
      const { rows } = await tx.query<UserView>(
        `SELECT ${COLUMNS} FROM users WHERE ${where} ORDER BY lower(display_name), id LIMIT $2 OFFSET $3`,
        [pattern, q.pageSize, (q.page - 1) * q.pageSize]);
      return { items: rows, total: count.rows[0]!.n, page: q.page, pageSize: q.pageSize };
    });
  }

  @Post('users') @RequirePermission('user.manage')
  async create(@Req() req: AppRequest, @Body() body: CreateUser): Promise<UserView> {
    const email = body.email.toLowerCase();
    const subject = await this.keycloak.createUser({ ...body, email });
    try {
      return await this.db.as(req.actor.id, async (tx) => {
        const { rows } = await tx.query<UserView>(
          `INSERT INTO users (auth_subject, email, display_name, role_key) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
          [subject, email, body.displayName.trim(), body.role]);
        await this.audit.record(tx, req, {
          action: 'user.created', entityType: 'user', entityId: rows[0]!.id, details: { email, role: body.role },
        });
        return rows[0]!;
      });
    } catch (error) {
      // Do not leave a sign-in account behind without a TestiQ user.
      await this.keycloak.deleteUser(subject);
      throw error;
    }
  }

  @Patch('users/:id') @RequirePermission('user.manage')
  update(@Req() req: AppRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateUser): Promise<UserView> {
    return this.db.as(req.actor.id, async (tx) => {
      await this.guardLastAdmin(tx, id, body);
      const { rows } = await tx.query<UserView & { auth_subject: string }>(
        `UPDATE users SET display_name = coalesce($2, display_name), role_key = coalesce($3, role_key), is_active = coalesce($4, is_active)
         WHERE id = $1 RETURNING ${COLUMNS}, auth_subject`,
        [id, body.displayName?.trim() ?? null, body.role ?? null, body.isActive ?? null]);
      if (!rows[0]) throw new NotFoundException('User not found.');
      const { auth_subject: subject, ...user } = rows[0];
      const { temporaryPassword, ...changes } = body;
      await this.audit.record(tx, req, {
        action: 'user.updated', entityType: 'user', entityId: id,
        details: { ...changes, ...(temporaryPassword ? { passwordReset: true } : {}) },
      });
      // Last, so a refusal by Keycloak rolls the database change back.
      if (temporaryPassword) await this.keycloak.resetPassword(subject, temporaryPassword);
      if (body.isActive !== undefined) await this.keycloak.setEnabled(subject, body.isActive);
      return user;
    });
  }

  private async guardLastAdmin(tx: Tx, id: string, body: UpdateUser): Promise<void> {
    const losesAdmin = body.isActive === false || (body.role !== undefined && body.role !== 'admin_tester');
    if (!losesAdmin) return;
    const { rows } = await tx.query<{ id: string }>(
      `SELECT id FROM users WHERE role_key = 'admin_tester' AND is_active ORDER BY id FOR UPDATE`);
    if (rows.length === 1 && rows[0]!.id === id) {
      throw new ConflictException('This is the only active Admin Tester. Add another one first.');
    }
  }
}
