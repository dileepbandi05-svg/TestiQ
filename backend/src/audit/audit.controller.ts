import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { CurrentActor, RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type Actor, type Page } from '../common/http.js';
import { Db } from '../db/db.service.js';

export class AuditQuery extends PageQuery {
  @IsOptional() @IsUUID()
  projectId?: string;

  @IsOptional() @IsIn(['success', 'denied'])
  outcome?: string;
}

export class AuditRecord {
  id: string;
  occurredAt: Date;
  actorName: string | null;
  projectName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  outcome: string;
  details: Record<string, unknown>;
  requestId: string | null;
}

@ApiTags('Audit') @ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly db: Db) {}

  @Get() @RequirePermission('audit.view')
  list(@CurrentActor() actor: Actor, @Query() q: AuditQuery): Promise<Page<AuditRecord>> {
    return this.db.as(actor.id, async (tx) => {
      const where = `($1::uuid IS NULL OR a.project_id = $1) AND ($2::text IS NULL OR a.outcome = $2)
        AND ($3::text IS NULL OR a.action ILIKE $3 OR u.display_name ILIKE $3)`;
      const args = [q.projectId ?? null, q.outcome ?? null, likePattern(q.search)];
      const from = `FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN projects p ON p.id = a.project_id WHERE ${where}`;
      const count = await tx.query<{ n: number }>(`SELECT count(*)::int AS n ${from}`, args);
      const { rows } = await tx.query<AuditRecord>(
        `SELECT a.id, a.occurred_at AS "occurredAt", u.display_name AS "actorName", p.name AS "projectName", a.action,
                a.entity_type AS "entityType", a.entity_id AS "entityId", a.outcome, a.details, a.request_id AS "requestId"
         ${from} ORDER BY a.id DESC LIMIT $4 OFFSET $5`,
        [...args, q.pageSize, (q.page - 1) * q.pageSize]);
      return { items: rows, total: count.rows[0]!.n, page: q.page, pageSize: q.pageSize };
    });
  }
}
