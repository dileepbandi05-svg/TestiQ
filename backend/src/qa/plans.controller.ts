import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, PartialType } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { found, paginate, ProjectScope, requireIds } from './project-scope.js';

export const PLAN_KINDS = ['smoke', 'sanity', 'regression', 'functional', 'negative', 'release'];

export class CreatePlan {
  @IsString() @Length(1, 200) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;
  @IsOptional() @IsString() @MaxLength(20000)
  description?: string;
  @IsIn(PLAN_KINDS)
  kind: string;
  @IsOptional() @IsUUID()
  environmentId?: string | null;
  /** Replaces the plan's test cases. They must be approved. */
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @ArrayUnique() @IsUUID(undefined, { each: true })
  testCaseIds?: string[];
}
export class UpdatePlan extends PartialType(CreatePlan) {
  @IsOptional() @IsIn(['draft', 'active', 'completed'])
  status?: string;
}
export class PlanView {
  id: string; number: number; name: string; description: string; kind: string; status: string;
  environmentId: string | null; environmentName: string | null; testCaseCount: number; updatedAt: Date;
}
const SELECT = `SELECT p.id, p.number, p.name, p.description, p.kind, p.status, p.environment_id AS "environmentId", e.name AS "environmentName",
  (SELECT count(*)::int FROM test_plan_cases c WHERE c.test_plan_id = p.id) AS "testCaseCount", p.updated_at AS "updatedAt"
  FROM test_plans p LEFT JOIN environments e ON e.id = p.environment_id`;

@ApiTags('Test plans') @ApiBearerAuth()
@Controller('projects/:projectId/test-plans')
export class PlansController {
  constructor(private readonly scope: ProjectScope) {}

  @Get() @RequirePermission('plan.manage')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: PageQuery): Promise<Page<PlanView>> {
    return this.scope.read(req, projectId, (tx) => paginate<PlanView>(tx,
      `${SELECT} WHERE p.project_id = $1 AND ($2::text IS NULL OR p.name ILIKE $2)`, [projectId, likePattern(q.search)], 'number DESC', q));
  }

  @Get(':id') @RequirePermission('plan.manage')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const plan = found((await tx.query<PlanView>(`${SELECT} WHERE p.project_id = $1 AND p.id = $2`, [projectId, id])).rows[0], 'Test plan');
      const cases = await tx.query<{ id: string; number: number; title: string; priority: string }>(
        `SELECT c.id, c.number, c.title, c.priority FROM test_plan_cases l JOIN test_cases c ON c.id = l.test_case_id WHERE l.test_plan_id = $1 ORDER BY c.number`, [id]);
      return { ...plan, testCases: cases.rows };
    });
  }

  @Post() @RequirePermission('plan.manage')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: CreatePlan): Promise<{ id: string; number: number }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await requireIds(tx, 'environments', projectId, [body.environmentId]);
      const { rows } = await tx.query<{ id: string; number: number }>(
        `INSERT INTO test_plans (project_id, name, description, kind, environment_id, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, number`,
        [projectId, body.name.trim(), body.description ?? '', body.kind, body.environmentId ?? null, req.actor.id]);
      await this.setCases(tx, projectId, rows[0]!.id, body.testCaseIds);
      await log('test_plan.created', rows[0]!.id, { name: body.name, kind: body.kind, testCases: body.testCaseIds?.length ?? 0 });
      return rows[0]!;
    });
  }

  @Patch(':id') @HttpCode(204) @RequirePermission('plan.manage')
  update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdatePlan): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await requireIds(tx, 'environments', projectId, [body.environmentId]);
      const { rowCount } = await tx.query(
        `UPDATE test_plans SET name = coalesce($3, name), description = coalesce($4, description), kind = coalesce($5, kind),
           environment_id = CASE WHEN $6 THEN $7 ELSE environment_id END, status = coalesce($8, status) WHERE project_id = $1 AND id = $2`,
        [projectId, id, body.name?.trim() ?? null, body.description ?? null, body.kind ?? null, body.environmentId !== undefined, body.environmentId ?? null, body.status ?? null]);
      found(rowCount || undefined, 'Test plan');
      await this.setCases(tx, projectId, id, body.testCaseIds);
      await log('test_plan.updated', id, { fields: Object.keys(body) });
    });
  }

  private async setCases(tx: Tx, projectId: string, planId: string, ids?: string[]): Promise<void> {
    if (!ids) return;
    await requireApproved(tx, projectId, ids);
    await tx.query('DELETE FROM test_plan_cases WHERE test_plan_id = $1', [planId]);
    await tx.query('INSERT INTO test_plan_cases (test_plan_id, test_case_id, project_id) SELECT $1, c, $2 FROM unnest($3::uuid[]) c', [planId, projectId, ids]);
  }
}

export async function requireApproved(tx: Tx, projectId: string, ids: string[]): Promise<void> {
  await requireIds(tx, 'test_cases', projectId, ids);
  const { rows } = await tx.query<{ number: number }>(`SELECT number FROM test_cases WHERE id = ANY($1::uuid[]) AND status <> 'approved' ORDER BY number LIMIT 10`, [ids]);
  if (rows.length) throw new BadRequestException(`Approve these test cases first: ${rows.map((r) => `TC-${r.number}`).join(', ')}`);
}
