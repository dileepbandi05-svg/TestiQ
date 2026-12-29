import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { PLAN_KINDS, requireApproved } from './plans.controller.js';
import { found, paginate, ProjectScope, requireAssignee, requireIds } from './project-scope.js';

const RESULTS = ['passed', 'failed', 'blocked', 'skipped'];

export class CreateExecutions {
  /** Either the cases of a plan, or testCaseIds. */
  @IsOptional() @IsUUID()
  testPlanId?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique() @IsUUID(undefined, { each: true })
  testCaseIds?: string[];
  /** Defaults to the plan's kind, or functional. */
  @IsOptional() @IsIn(PLAN_KINDS)
  kind?: string;
  @IsOptional() @IsUUID()
  environmentId?: string;
  @IsOptional() @IsUUID()
  assignedTo?: string;
}
export class UpdateStep {
  @IsIn(['not_run', ...RESULTS])
  status: string;
  @IsOptional() @IsString() @MaxLength(20000)
  actualResult?: string;
}
export class FinishExecution {
  /** Needed only when the test case has no steps. Otherwise the result follows from the steps. */
  @IsOptional() @IsIn(RESULTS)
  status?: string;
  @IsOptional() @IsString() @MaxLength(20000)
  comment?: string;
  @IsOptional() @IsString() @MaxLength(200)
  browserDevice?: string;
}
export class ExecutionQuery extends PageQuery {
  @IsOptional() @IsIn(['not_run', ...RESULTS, 'retest_required'])
  status?: string;
  @IsOptional() @IsIn(['me'])
  assigned?: string;
  @IsOptional() @IsUUID()
  testPlanId?: string;
}
export class ExecutionView {
  id: string; number: number; testCaseId: string; testCaseNumber: number | null; title: string; kind: string; status: string;
  environmentName: string | null; planName: string | null; assignedTo: string | null; assigneeName: string | null; executedBy: string | null;
  retestOf: string | null; jobId: string | null; browserDevice: string; comment: string; preconditions: string; testData: string;
  startedAt: Date | null; finishedAt: Date | null; createdAt: Date;
}
const SELECT = `SELECT e.id, e.number, e.test_case_id AS "testCaseId", c.number AS "testCaseNumber", e.title, e.kind, e.status, n.name AS "environmentName",
  p.name AS "planName", e.assigned_to AS "assignedTo", a.display_name AS "assigneeName", x.display_name AS "executedBy", e.retest_of AS "retestOf", e.job_id AS "jobId",
  e.browser_device AS "browserDevice", e.comment, e.preconditions, e.test_data AS "testData", e.started_at AS "startedAt", e.finished_at AS "finishedAt", e.created_at AS "createdAt"
  FROM test_executions e LEFT JOIN test_cases c ON c.id = e.test_case_id LEFT JOIN environments n ON n.id = e.environment_id
  LEFT JOIN test_plans p ON p.id = e.test_plan_id LEFT JOIN users a ON a.id = e.assigned_to LEFT JOIN users x ON x.id = e.executed_by`;

@ApiTags('Executions') @ApiBearerAuth()
@Controller('projects/:projectId/executions')
export class ExecutionsController {
  constructor(private readonly scope: ProjectScope) {}

  /** Junior Testers receive only executions assigned to them. */
  @Get() @RequirePermission('execution.run')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: ExecutionQuery): Promise<Page<ExecutionView>> {
    return this.scope.read(req, projectId, (tx) => paginate<ExecutionView>(tx,
      `${SELECT} WHERE e.project_id = $1 AND ($2::text IS NULL OR e.status = $2) AND ($3::uuid IS NULL OR e.assigned_to = $3)
         AND ($4::uuid IS NULL OR e.test_plan_id = $4) AND ($5::text IS NULL OR e.title ILIKE $5)`,
      [projectId, q.status ?? null, q.assigned ? req.actor.id : null, q.testPlanId ?? null, likePattern(q.search)], 'number DESC', q));
  }

  @Get(':id') @RequirePermission('execution.run')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const execution = found((await tx.query<ExecutionView>(`${SELECT} WHERE e.project_id = $1 AND e.id = $2`, [projectId, id])).rows[0], 'Execution');
      const steps = await tx.query<{ position: number; action: string; expectedResult: string; actualResult: string; status: string }>(
        `SELECT position, action, expected_result AS "expectedResult", actual_result AS "actualResult", status FROM test_execution_steps WHERE execution_id = $1 ORDER BY position`, [id]);
      const defects = await tx.query<{ id: string; number: number; title: string; status: string; relation: string }>(
        `SELECT d.id, d.number, d.title, d.status, l.relation FROM defect_links l JOIN defects d ON d.id = l.defect_id WHERE l.execution_id = $1 ORDER BY d.number`, [id]);
      return { ...execution, steps: steps.rows, defects: defects.rows };
    });
  }

  @Post() @RequirePermission('execution.manage')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: CreateExecutions): Promise<{ created: number; ids: string[] }> {
    if (!body.testPlanId === !body.testCaseIds) throw new BadRequestException('Give either testPlanId or testCaseIds.');
    return this.scope.write(req, projectId, async (tx, log) => {
      let { testCaseIds: caseIds, kind, environmentId } = body;
      if (body.testPlanId) {
        const plan = found((await tx.query<{ kind: string; environment_id: string | null; status: string }>(
          'SELECT kind, environment_id, status FROM test_plans WHERE project_id = $1 AND id = $2', [projectId, body.testPlanId])).rows[0], 'Test plan');
        if (plan.status === 'completed') throw new ConflictException('This plan is completed.');
        caseIds = (await tx.query<{ id: string }>('SELECT test_case_id AS id FROM test_plan_cases WHERE test_plan_id = $1', [body.testPlanId])).rows.map((r) => r.id);
        if (!caseIds.length) throw new BadRequestException('This plan has no test cases.');
        kind ??= plan.kind;
        environmentId ??= plan.environment_id ?? undefined;
      }
      await requireApproved(tx, projectId, caseIds!);
      await requireIds(tx, 'environments', projectId, [environmentId]);
      await requireAssignee(tx, projectId, body.assignedTo);
      const ids: string[] = [];
      for (const caseId of caseIds!) {
        ids.push(await startExecution(tx, projectId, req.actor.id, { caseId, kind: kind ?? 'functional', planId: body.testPlanId, environmentId, assignedTo: body.assignedTo }));
      }
      if (body.testPlanId) await tx.query(`UPDATE test_plans SET status = 'active' WHERE id = $1 AND status = 'draft'`, [body.testPlanId]);
      await log('execution.created', body.testPlanId ? undefined : ids[0], { count: ids.length, testPlanId: body.testPlanId, assignedTo: body.assignedTo });
      return { created: ids.length, ids };
    });
  }

  @Patch(':id/steps/:position') @HttpCode(204) @RequirePermission('execution.run')
  step(
    @Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string,
    @Param('position', ParseIntPipe) position: number, @Body() body: UpdateStep,
  ): Promise<void> {
    if (body.status === 'failed' && !body.actualResult?.trim()) throw new BadRequestException('Describe the actual result of a failed step.');
    return this.scope.write(req, projectId, async (tx) => {
      const { rowCount } = await tx.query(
        'UPDATE test_execution_steps SET status = $4, actual_result = coalesce($5, actual_result) WHERE project_id = $1 AND execution_id = $2 AND position = $3',
        [projectId, id, position, body.status, body.actualResult ?? null]);
      found(rowCount || undefined, 'Step');
      await tx.query('UPDATE test_executions SET started_at = now() WHERE id = $1 AND started_at IS NULL', [id]);
    });
  }

  /** Records the result. It cannot be changed afterwards. */
  @Post(':id/finish') @HttpCode(200) @RequirePermission('execution.run')
  finish(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: FinishExecution): Promise<{ status: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const execution = found((await tx.query<{ finished_at: Date | null }>(
        'SELECT finished_at FROM test_executions WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Execution');
      if (execution.finished_at) throw new ConflictException('This execution is already finished.');
      const steps = (await tx.query<{ status: string }>('SELECT status FROM test_execution_steps WHERE execution_id = $1', [id])).rows.map((s) => s.status);
      const status = overallResult(steps, body.status);
      await tx.query(
        `UPDATE test_executions SET status = $2, comment = coalesce($3, comment), browser_device = coalesce($4, browser_device), executed_by = $5,
           started_at = coalesce(started_at, now()), finished_at = now() WHERE id = $1`, [id, status, body.comment ?? null, body.browserDevice ?? null, req.actor.id]);
      await log('execution.finished', id, { status });
      return { status };
    });
  }
}

/** The result follows from the steps, so a run cannot be recorded as passed while a step failed or was not run. */
export function overallResult(steps: string[], given?: string): string {
  if (!steps.length) {
    if (!given) throw new BadRequestException('Choose a result.');
    return given;
  }
  if (steps.includes('failed')) return 'failed';
  if (steps.includes('blocked')) return 'blocked';
  if (steps.includes('not_run')) throw new BadRequestException('Give every step a result first.');
  return steps.every((s) => s === 'skipped') ? 'skipped' : 'passed';
}

/** Creates a run with a copy of the test case as it is now. */
export async function startExecution(
  tx: Tx, projectId: string, userId: string,
  run: { caseId: string; kind: string; planId?: string; environmentId?: string | null; assignedTo?: string | null; retestOf?: string },
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO test_executions (project_id, test_case_id, title, preconditions, test_data, kind, test_plan_id, environment_id, assigned_to, retest_of, created_by)
     SELECT project_id, id, title, preconditions, test_data, $3, $4, $5, $6, $7, $8 FROM test_cases WHERE project_id = $1 AND id = $2 RETURNING id`,
    [projectId, run.caseId, run.kind, run.planId ?? null, run.environmentId ?? null, run.assignedTo ?? null, run.retestOf ?? null, userId]);
  await tx.query(
    `INSERT INTO test_execution_steps (execution_id, project_id, position, action, expected_result)
     SELECT $1, project_id, position, action, expected_result FROM test_steps WHERE test_case_id = $2`, [rows[0]!.id, run.caseId]);
  return rows[0]!.id;
}
