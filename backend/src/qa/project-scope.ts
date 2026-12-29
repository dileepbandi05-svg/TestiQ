import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AppRequest, Page, PageQuery } from '../common/http.js';
import { Db, type Tx } from '../db/db.service.js';

export const LEVELS = ['low', 'medium', 'high', 'critical'];

export interface Project { id: string; key: string; name: string; status: string }

/** Everything below a project goes through here: access check, transaction and audit in one place. */
@Injectable()
export class ProjectScope {
  constructor(private readonly db: Db, private readonly audit: AuditService) {}

  read<T>(req: AppRequest, projectId: string, work: (tx: Tx, project: Project) => Promise<T>): Promise<T> {
    return this.db.as(req.actor.id, async (tx) => work(tx, await this.project(tx, projectId)));
  }

  /** Like read, but refuses archived projects and gives `log` for the audit record of the change. */
  write<T>(
    req: AppRequest, projectId: string,
    work: (tx: Tx, log: (action: string, entityId: string | undefined, details?: Record<string, unknown>) => Promise<void>, project: Project) => Promise<T>,
  ): Promise<T> {
    return this.db.as(req.actor.id, async (tx) => {
      const project = await this.project(tx, projectId);
      if (project.status === 'archived') throw new ConflictException('This project is archived. Restore it to make changes.');
      return work(tx, (action, entityId, details) =>
        this.audit.record(tx, req, { action, entityType: action.split('.')[0]!, entityId, projectId, details }), project);
    });
  }

  private async project(tx: Tx, id: string): Promise<Project> {
    const { rows } = await tx.query<Project>('SELECT id, key, name, status FROM projects WHERE id = $1', [id]);
    if (!rows[0]) throw new NotFoundException('Project not found.');
    return rows[0];
  }
}

/** Runs a filtered list query. `sql` holds the rows; `args` are $1..$n; the order must be total. */
export async function paginate<T extends object>(tx: Tx, sql: string, args: unknown[], order: string, q: PageQuery): Promise<Page<T>> {
  const count = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sql}) t`, args);
  const { rows } = await tx.query<T>(
    `SELECT * FROM (${sql}) t ORDER BY ${order} LIMIT ${Number(q.pageSize)} OFFSET ${(Number(q.page) - 1) * Number(q.pageSize)}`, args);
  return { items: rows, total: count.rows[0]!.n, page: q.page, pageSize: q.pageSize };
}

export function found<T>(row: T | undefined, what: string): T {
  if (!row) throw new NotFoundException(`${what} not found.`);
  return row;
}

/** Checks that ids belong to the project, so the user gets a clear message rather than a constraint error. */
export async function requireIds(tx: Tx, table: 'requirements' | 'test_cases' | 'test_suites' | 'environments' | 'test_plans' | 'automation_files' | 'browser_configurations' | 'service_collections' | 'git_repositories', projectId: string, ids: (string | null | undefined)[]): Promise<void> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (!wanted.length) return;
  const { rowCount } = await tx.query(`SELECT 1 FROM ${table} WHERE project_id = $1 AND id = ANY($2::uuid[])`, [projectId, wanted]);
  if (rowCount !== wanted.length) throw new BadRequestException(`Some ${table.replaceAll('_', ' ')} do not exist in this project.`);
}

/** An assignee must be active and able to open the project. */
export async function requireAssignee(tx: Tx, projectId: string, userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const { rowCount } = await tx.query(
    `SELECT 1 FROM users u WHERE u.id = $2 AND u.is_active AND (u.role_key = 'admin_tester'
       OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = $1 AND m.user_id = u.id))`, [projectId, userId]);
  if (!rowCount) throw new BadRequestException('The assignee must be an active member of this project.');
}
