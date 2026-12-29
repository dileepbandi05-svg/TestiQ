import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, OmitType, PartialType } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import { startExecution } from './executions.controller.js';
import { found, LEVELS, paginate, ProjectScope, requireAssignee, requireIds } from './project-scope.js';

const STATUSES = ['open', 'in_progress', 'resolved', 'retest', 'closed', 'reopened', 'rejected'];
/** Manual moves. `retest` is entered with the retest action and left when the retest finishes. */
export const NEXT: Record<string, string[]> = {
  open: ['in_progress', 'resolved', 'rejected'],
  in_progress: ['open', 'resolved', 'rejected'],
  resolved: ['reopened', 'closed'],
  retest: ['reopened'],
  closed: ['reopened'],
  reopened: ['in_progress', 'resolved', 'rejected'],
  rejected: ['reopened'],
};

export class CreateDefect {
  @IsString() @Length(1, 300) @Matches(/\S/, { message: 'title must not be blank' })
  title: string;
  @IsOptional() @IsString() @MaxLength(20000)
  description?: string;
  @IsOptional() @IsString() @MaxLength(20000)
  stepsToReproduce?: string;
  @IsOptional() @IsString() @MaxLength(20000)
  expectedResult?: string;
  @IsOptional() @IsString() @MaxLength(20000)
  actualResult?: string;
  @IsOptional() @IsString() @MaxLength(200)
  browserDevice?: string;
  @IsOptional() @IsString() @MaxLength(200000)
  consoleLog?: string;
  @IsOptional() @IsString() @MaxLength(200000)
  networkLog?: string;
  @IsOptional() @IsString() @MaxLength(200000)
  stackTrace?: string;
  @IsOptional() @IsIn(LEVELS)
  severity?: string;
  @IsOptional() @IsIn(LEVELS)
  priority?: string;
  @IsOptional() @IsUUID()
  environmentId?: string | null;
  /** The execution that found the defect. */
  @IsOptional() @IsUUID()
  executionId?: string;
  /** The result of an automated run that shows the defect. */
  @IsOptional() @IsUUID()
  automationResultId?: string;
}
export class UpdateDefect extends PartialType(OmitType(CreateDefect, ['executionId', 'automationResultId'] as const)) {
  @IsOptional() @IsIn(STATUSES)
  status?: string;
  /** Required when the defect is resolved or rejected. */
  @IsOptional() @IsString() @MaxLength(20000)
  resolution?: string;
  @IsOptional() @IsUUID()
  assignedTo?: string | null;
}
export class RetestDefect {
  @IsOptional() @IsUUID()
  assignedTo?: string;
}
export class CommentInput {
  @IsString() @Length(1, 10000) @Matches(/\S/, { message: 'body must not be blank' })
  body: string;
}
export class DefectQuery extends PageQuery {
  @IsOptional() @IsIn(STATUSES)
  status?: string;
  @IsOptional() @IsIn(LEVELS)
  severity?: string;
}
export class DefectView {
  id: string; number: number; title: string; description: string; stepsToReproduce: string; expectedResult: string; actualResult: string;
  environmentId: string | null; environmentName: string | null; browserDevice: string; severity: string; priority: string; status: string; resolution: string;
  reportedBy: string; assignedTo: string | null; assigneeName: string | null; createdAt: Date; updatedAt: Date;
}
const FIELDS: Record<string, string> = {
  title: 'title', description: 'description', stepsToReproduce: 'steps_to_reproduce', expectedResult: 'expected_result', actualResult: 'actual_result',
  browserDevice: 'browser_device', consoleLog: 'console_log', networkLog: 'network_log', stackTrace: 'stack_trace', severity: 'severity', priority: 'priority',
  environmentId: 'environment_id', automationResultId: 'automation_result_id', status: 'status', resolution: 'resolution', assignedTo: 'assigned_to',
};
const SELECT = `SELECT d.id, d.number, d.title, d.description, d.steps_to_reproduce AS "stepsToReproduce", d.expected_result AS "expectedResult", d.actual_result AS "actualResult",
  d.environment_id AS "environmentId", n.name AS "environmentName", d.browser_device AS "browserDevice", d.severity, d.priority, d.status, d.resolution,
  r.display_name AS "reportedBy", d.assigned_to AS "assignedTo", a.display_name AS "assigneeName", d.created_at AS "createdAt", d.updated_at AS "updatedAt"`;
const FROM = `FROM defects d LEFT JOIN environments n ON n.id = d.environment_id LEFT JOIN users r ON r.id = d.reported_by LEFT JOIN users a ON a.id = d.assigned_to`;

@ApiTags('Defects') @ApiBearerAuth()
@Controller('projects/:projectId/defects')
export class DefectsController {
  constructor(private readonly scope: ProjectScope) {}

  @Get()
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: DefectQuery): Promise<Page<DefectView>> {
    return this.scope.read(req, projectId, (tx) => paginate<DefectView>(tx,
      `${SELECT} ${FROM} WHERE d.project_id = $1 AND ($2::text IS NULL OR d.status = $2) AND ($3::text IS NULL OR d.severity = $3) AND ($4::text IS NULL OR d.title ILIKE $4 OR d.description ILIKE $4)`,
      [projectId, q.status ?? null, q.severity ?? null, likePattern(q.search)], 'number DESC', q));
  }

  @Get(':id')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const defect = found((await tx.query<DefectView & { consoleLog: string; networkLog: string; stackTrace: string }>(
        `${SELECT}, d.console_log AS "consoleLog", d.network_log AS "networkLog", d.stack_trace AS "stackTrace" ${FROM} WHERE d.project_id = $1 AND d.id = $2`, [projectId, id])).rows[0], 'Defect');
      const comments = await tx.query<{ id: string; author: string; body: string; createdAt: Date }>(
        `SELECT c.id, u.display_name AS author, c.body, c.created_at AS "createdAt" FROM defect_comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.defect_id = $1 ORDER BY c.created_at`, [id]);
      // Executions the user may not see are left out by the database.
      const executions = await tx.query<{ id: string; number: number; title: string; status: string; relation: string }>(
        `SELECT e.id, e.number, e.title, e.status, l.relation FROM defect_links l JOIN test_executions e ON e.id = l.execution_id WHERE l.defect_id = $1 ORDER BY e.number`, [id]);
      const automation = await tx.query<{ jobId: string; jobNumber: number; jobType: string; title: string }>(
        `SELECT j.id AS "jobId", j.number AS "jobNumber", j.type AS "jobType", r.title FROM defects d JOIN automation_results r ON r.id = d.automation_result_id JOIN automation_jobs j ON j.id = r.job_id WHERE d.id = $1`, [id]);
      return { ...defect, automation: automation.rows[0] ?? null, comments: comments.rows, executions: executions.rows, nextStatuses: NEXT[defect.status]! };
    });
  }

  @Post() @RequirePermission('defect.create')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: CreateDefect): Promise<{ id: string; number: number }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { executionId, ...fields } = body;
      await requireIds(tx, 'environments', projectId, [body.environmentId]);
      if (executionId) {
        const run = found((await tx.query<{ status: string; environment_id: string | null }>(
          'SELECT status, environment_id FROM test_executions WHERE project_id = $1 AND id = $2', [projectId, executionId])).rows[0], 'Execution');
        fields.environmentId ??= run.environment_id;
      }
      if (body.automationResultId) {
        const result = found((await tx.query<{ environment_id: string | null }>('SELECT j.environment_id FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id WHERE r.project_id = $1 AND r.id = $2', [projectId, body.automationResultId])).rows[0], 'Result');
        fields.environmentId ??= result.environment_id;
      }
      const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
      const { rows } = await tx.query<{ id: string; number: number }>(
        `INSERT INTO defects (project_id, reported_by, ${entries.map(([k]) => FIELDS[k]).join(', ')}) VALUES ($1, $2, ${entries.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING id, number`,
        [projectId, req.actor.id, ...entries.map(([, v]) => v)]);
      if (executionId) {
        await tx.query(`INSERT INTO defect_links (defect_id, execution_id, project_id, relation) VALUES ($1, $2, $3, 'found_by')`, [rows[0]!.id, executionId, projectId]);
      }
      await log('defect.created', rows[0]!.id, { title: body.title, severity: body.severity, executionId });
      return rows[0]!;
    });
  }

  @Patch(':id') @HttpCode(204) @RequirePermission('defect.manage')
  update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateDefect): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const current = found((await tx.query<{ status: string; resolution: string }>(
        'SELECT status, resolution FROM defects WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Defect');
      if (body.status && body.status !== current.status) {
        if (!NEXT[current.status]!.includes(body.status)) throw new ConflictException(`A defect cannot go from ${current.status} to ${body.status}.`);
        if (['resolved', 'rejected'].includes(body.status) && !body.resolution?.trim()) throw new BadRequestException('Describe the resolution.');
      }
      await requireIds(tx, 'environments', projectId, [body.environmentId]);
      await requireAssignee(tx, projectId, body.assignedTo);
      const entries = Object.entries(body).filter(([, v]) => v !== undefined);
      if (!entries.length) return;
      await tx.query(`UPDATE defects SET ${entries.map(([k], i) => `${FIELDS[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...entries.map(([, v]) => v)]);
      await log('defect.updated', id, { fields: entries.map(([k]) => k), ...(body.status ? { from: current.status, to: body.status } : {}) });
    });
  }

  @Post(':id/comments') @RequirePermission('defect.create')
  comment(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: CommentInput): Promise<{ id: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      found((await tx.query('SELECT 1 FROM defects WHERE project_id = $1 AND id = $2', [projectId, id])).rows[0], 'Defect');
      const { rows } = await tx.query<{ id: string }>('INSERT INTO defect_comments (defect_id, project_id, author_id, body) VALUES ($1, $2, $3, $4) RETURNING id', [id, projectId, req.actor.id, body.body.trim()]);
      await log('defect.commented', id);
      return rows[0]!;
    });
  }

  /** Assigns a new run of the test that found the defect. Its result closes or reopens the defect. */
  @Post(':id/retest') @RequirePermission('defect.manage')
  retest(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: RetestDefect): Promise<{ executionId: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const defect = found((await tx.query<{ status: string }>('SELECT status FROM defects WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Defect');
      if (defect.status !== 'resolved') throw new ConflictException('Only a resolved defect can be retested.');
      const original = (await tx.query<{ id: string; test_case_id: string; environment_id: string | null; test_plan_id: string | null; assigned_to: string | null; status: string }>(
        `SELECT e.id, e.test_case_id, e.environment_id, e.test_plan_id, e.assigned_to, e.status FROM defect_links l JOIN test_executions e ON e.id = l.execution_id
         WHERE l.defect_id = $1 AND l.relation = 'found_by'`, [id])).rows[0];
      if (!original) throw new ConflictException('This defect was not found by a test, so there is nothing to run again. Close or reopen it by hand.');
      const assignedTo = body.assignedTo ?? original.assigned_to;
      await requireAssignee(tx, projectId, assignedTo);
      const executionId = await startExecution(tx, projectId, req.actor.id, {
        caseId: original.test_case_id, kind: 'retest', planId: original.test_plan_id ?? undefined, environmentId: original.environment_id, assignedTo, retestOf: original.id });
      await tx.query(`INSERT INTO defect_links (defect_id, execution_id, project_id, relation) VALUES ($1, $2, $3, 'retested_by')`, [id, executionId, projectId]);
      if (original.status === 'failed') await tx.query(`UPDATE test_executions SET status = 'retest_required' WHERE id = $1`, [original.id]);
      await tx.query(`UPDATE defects SET status = 'retest' WHERE id = $1`, [id]);
      await log('defect.retest_requested', id, { executionId, assignedTo });
      return { executionId };
    });
  }
}
