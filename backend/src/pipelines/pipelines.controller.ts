import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { SUITES } from '../api-framework/checks.js';
import { usableEnvironment } from '../automation/job-starter.js';
import { Live } from '../automation/live.js';
import { hashToken, newToken } from '../automation/tokens.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { found, paginate, ProjectScope, requireIds } from '../qa/project-scope.js';
import { PipelineService, type Step } from './pipelines.service.js';

export class StepInput {
  @IsIn(['browser', 'java', 'collection', 'security'])
  type: 'browser' | 'java' | 'collection' | 'security';
  /** For security scans: the website, which must be permitted, or the pipeline's repository. Scans that attack need a person. */
  @ValidateIf((s: StepInput) => s.type === 'security') @IsIn(['web', 'repository'])
  scan?: 'web' | 'repository';
  /** For browser tests. Without it, every approved test. */
  @IsOptional() @IsString() @Length(1, 40)
  tag?: string;
  /** For Java API tests. Without it, every approved one. */
  @IsOptional() @IsIn(SUITES)
  suite?: string;
  @ValidateIf((s: StepInput) => s.type === 'collection') @IsUUID()
  collectionId?: string;
}
export class PipelineInput {
  @IsString() @Length(1, 120) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;
  @IsUUID()
  environmentId: string;
  @IsOptional() @IsUUID()
  configurationId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => StepInput)
  steps: StepInput[];
  /** Percent of the tests that must pass. */
  @IsInt() @Min(1) @Max(100)
  minPassRate: number = 100;
  /** The gate stays closed while a critical defect is open. */
  @IsBoolean()
  blockOnCritical: boolean = false;
  @IsOptional() @IsUUID()
  repositoryId?: string;
  @IsBoolean()
  onCommit: boolean = false;
  @IsBoolean()
  onPullRequest: boolean = false;
  /** Writes the result to the commit at the Git host. */
  @IsBoolean()
  reportStatus: boolean = false;
  /** Required for production: the pipeline then runs there without asking each time. */
  @IsOptional() @IsBoolean()
  confirmProduction?: boolean;
}
export class StartPipeline {
  @IsOptional() @IsBoolean()
  confirmProduction?: boolean;
}
export class PipelineRunQuery extends PageQuery {
  @IsOptional() @IsUUID()
  pipelineId?: string;
  @IsOptional() @IsIn(['running', 'passed', 'failed', 'cancelled', 'error'])
  status?: string;
}
export class PipelineView {
  id: string; name: string; environmentId: string | null; environmentName: string | null; production: boolean; configurationId: string | null; steps: Step[]; minPassRate: number; blockOnCritical: boolean;
  repositoryId: string | null; repository: string | null; onCommit: boolean; onPullRequest: boolean; reportStatus: boolean; hasToken: boolean; updatedBy: string | null; updatedAt: Date; lastRunId: string | null; lastStatus: string | null;
}
export class PipelineRunView {
  id: string; number: number; pipelineId: string; name: string; trigger: string; commit: string | null; branch: string; pull: number | null; status: string; error: string;
  checks: { check: string; ok: boolean; limit: number; actual: number }[]; minPassRate: number; report: string; reportError: string; createdBy: string | null; createdAt: Date; finishedAt: Date | null; passed: number; total: number;
}

const PIPELINE = `SELECT l.id, l.name, l.environment_id AS "environmentId", e.name AS "environmentName", coalesce(e.kind = 'production', false) AS production, l.configuration_id AS "configurationId", l.steps, l.min_pass_rate AS "minPassRate",
  l.block_on_critical AS "blockOnCritical", l.repository_id AS "repositoryId", g.path AS repository, l.on_commit AS "onCommit", l.on_pull_request AS "onPullRequest", l.report_status AS "reportStatus", l.token_hash IS NOT NULL AS "hasToken",
  u.display_name AS "updatedBy", l.updated_at AS "updatedAt", last.id AS "lastRunId", last.status AS "lastStatus"
  FROM ci_cd_pipelines l LEFT JOIN environments e ON e.id = l.environment_id LEFT JOIN git_repositories g ON g.id = l.repository_id LEFT JOIN users u ON u.id = l.updated_by
  LEFT JOIN LATERAL (SELECT x.id, x.status FROM ci_cd_pipeline_runs x WHERE x.pipeline_id = l.id ORDER BY x.number DESC LIMIT 1) last ON true`;
export const PIPELINE_RUN = `SELECT x.id, x.number, x.pipeline_id AS "pipelineId", l.name, x.trigger, x.commit_sha AS commit, x.branch, x.pull_number AS pull, x.status, x.error, x.checks, x.min_pass_rate AS "minPassRate", x.report, x.report_error AS "reportError",
  u.display_name AS "createdBy", x.created_at AS "createdAt", x.finished_at AS "finishedAt", n.passed, n.total
  FROM ci_cd_pipeline_runs x JOIN ci_cd_pipelines l ON l.id = x.pipeline_id LEFT JOIN users u ON u.id = x.created_by
  LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE r.status = 'passed')::int AS passed, count(*) FILTER (WHERE r.status <> 'skipped')::int AS total
    FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id WHERE j.pipeline_run_id = x.id) n ON true`;

/** Sets of tests with a gate, started by a person, a CI system, a change in Git or a schedule. */
@ApiTags('CI/CD pipelines') @ApiBearerAuth()
@Controller('projects/:projectId/pipelines')
export class PipelinesController {
  constructor(private readonly scope: ProjectScope, private readonly pipelines: PipelineService, private readonly live: Live) {}

  @Get() @RequirePermission('automation.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: PageQuery): Promise<Page<PipelineView>> {
    return this.scope.read(req, projectId, (tx) => paginate<PipelineView>(tx, `${PIPELINE} WHERE l.project_id = $1 AND l.archived_at IS NULL AND ($2::text IS NULL OR l.name ILIKE $2)`, [projectId, likePattern(q.search)], 'lower(name), id', q));
  }

  @Post() @RequirePermission('automation.manage')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: PipelineInput): Promise<{ id: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const values = await this.values(tx, req, projectId, body);
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO ci_cd_pipelines (project_id, name, environment_id, configuration_id, steps, min_pass_rate, block_on_critical, repository_id, on_commit, on_pull_request, report_status, confirmed_production, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`, [projectId, ...values]);
      await log('pipeline.created', rows[0]!.id, { name: body.name, onCommit: body.onCommit, onPullRequest: body.onPullRequest });
      return rows[0]!;
    });
  }

  @Get('runs') @RequirePermission('automation.view')
  runs(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: PipelineRunQuery): Promise<Page<PipelineRunView>> {
    return this.scope.read(req, projectId, (tx) => paginate<PipelineRunView>(tx,
      `${PIPELINE_RUN} WHERE x.project_id = $1 AND ($2::uuid IS NULL OR x.pipeline_id = $2) AND ($3::text IS NULL OR x.status = $3) AND ($4::text IS NULL OR l.name ILIKE $4 OR x.branch ILIKE $4 OR x.commit_sha ILIKE $4)`,
      [projectId, q.pipelineId ?? null, q.status ?? null, likePattern(q.search)], 'number DESC', q));
  }

  @Get('runs/:id') @RequirePermission('automation.view')
  run(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const run = found((await tx.query<PipelineRunView>(`${PIPELINE_RUN} WHERE x.project_id = $1 AND x.id = $2`, [projectId, id])).rows[0], 'Pipeline run');
      const { rows: jobs } = await tx.query<{ id: string; number: number; type: string; title: string; status: string; error: string; passed: number; total: number }>(
        `SELECT j.id, j.number, j.type, j.title, j.status, j.error, count(r.id) FILTER (WHERE r.status = 'passed')::int AS passed, count(r.id) FILTER (WHERE r.status <> 'skipped')::int AS total
         FROM automation_jobs j LEFT JOIN automation_results r ON r.job_id = j.id WHERE j.pipeline_run_id = $1 GROUP BY j.id ORDER BY j.number`, [id]);
      return { ...run, jobs };
    });
  }

  /** Waiting jobs end at once, running ones when their runner has stopped. */
  @Post('runs/:id/cancel') @HttpCode(204) @RequirePermission('automation.run')
  async cancel(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const jobs = await this.scope.write(req, projectId, async (tx, log) => {
      found((await tx.query('SELECT 1 FROM ci_cd_pipeline_runs WHERE project_id = $1 AND id = $2', [projectId, id])).rows[0], 'Pipeline run');
      const { rows } = await tx.query<{ id: string; status: string }>(
        `UPDATE automation_jobs SET cancel_requested_at = coalesce(cancel_requested_at, now()), status = CASE status WHEN 'queued' THEN 'cancelled' ELSE status END, finished_at = CASE status WHEN 'queued' THEN now() END
         WHERE pipeline_run_id = $1 AND finished_at IS NULL RETURNING id, status`, [id]);
      if (rows.length) await log('pipeline.cancelled', id, { jobs: rows.length });
      return rows;
    });
    for (const job of jobs) this.live.job({ ...job, projectId });
  }

  @Get(':id') @RequirePermission('automation.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const pipeline = found((await tx.query<PipelineView>(`${PIPELINE} WHERE l.project_id = $1 AND l.id = $2 AND l.archived_at IS NULL`, [projectId, id])).rows[0], 'Pipeline');
      const wanted = pipeline.steps.flatMap((s) => s.type === 'collection' ? [s.collectionId] : []);
      const { rows: collections } = await tx.query<{ id: string; name: string; kind: string }>('SELECT id, name, kind FROM service_collections WHERE project_id = $1 AND id = ANY($2::uuid[])', [projectId, wanted]);
      return { ...pipeline, collections };
    });
  }

  @Put(':id') @HttpCode(204) @RequirePermission('automation.manage')
  update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: PipelineInput): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await this.lock(tx, projectId, id);
      await tx.query(
        `UPDATE ci_cd_pipelines SET name = $2, environment_id = $3, configuration_id = $4, steps = $5, min_pass_rate = $6, block_on_critical = $7, repository_id = $8, on_commit = $9, on_pull_request = $10,
           report_status = $11, confirmed_production = $12, updated_by = $13 WHERE id = $1`, [id, ...await this.values(tx, req, projectId, body)]);
      await log('pipeline.updated', id, { name: body.name, minPassRate: body.minPassRate, blockOnCritical: body.blockOnCritical, onCommit: body.onCommit, onPullRequest: body.onPullRequest });
    });
  }

  /** Its earlier runs stay readable. Its schedules and its token stop working. */
  @Delete(':id') @HttpCode(204) @RequirePermission('automation.manage')
  remove(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { name } = await this.lock(tx, projectId, id);
      await tx.query('DELETE FROM schedules WHERE pipeline_id = $1', [id]);
      await tx.query('UPDATE ci_cd_pipelines SET archived_at = now(), token_hash = NULL WHERE id = $1', [id]);
      await log('pipeline.deleted', id, { name });
    });
  }

  @Post(':id/runs') @RequirePermission('automation.run')
  start(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: StartPipeline): Promise<{ id: string; number: number }> {
    return this.pipelines.start(req, projectId, id, { trigger: 'person' }, body.confirmProduction);
  }

  /** The token for a CI system, shown this once. A new one replaces the old one. */
  @Post(':id/token') @RequirePermission('automation.manage')
  token(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<{ token: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { name, environment_id: environmentId, confirmed_production: confirmProduction } = await this.lock(tx, projectId, id);
      // Whoever holds the token can start the pipeline, so making one takes the same rights as starting it.
      if (!environmentId) throw new ConflictException('The environment of this pipeline was deleted. Choose another one first.');
      await usableEnvironment(tx, req, projectId, { environmentId, confirmProduction });
      const token = `tiq_${newToken()}`;
      await tx.query('UPDATE ci_cd_pipelines SET token_hash = $2 WHERE id = $1', [id, hashToken(token)]);
      await log('pipeline.token_created', id, { name });
      return { token };
    });
  }
  @Delete(':id/token') @HttpCode(204) @RequirePermission('automation.manage')
  removeToken(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { name } = await this.lock(tx, projectId, id);
      await tx.query('UPDATE ci_cd_pipelines SET token_hash = NULL WHERE id = $1', [id]);
      await log('pipeline.token_removed', id, { name });
    });
  }

  private async lock(tx: Tx, projectId: string, id: string) {
    return found((await tx.query<{ name: string; environment_id: string | null; confirmed_production: boolean }>(
      'SELECT name, environment_id, confirmed_production FROM ci_cd_pipelines WHERE project_id = $1 AND id = $2 AND archived_at IS NULL FOR UPDATE', [projectId, id])).rows[0], 'Pipeline');
  }

  private async values(tx: Tx, req: AppRequest, projectId: string, body: PipelineInput): Promise<unknown[]> {
    const { kind } = await usableEnvironment(tx, req, projectId, body);
    await requireIds(tx, 'browser_configurations', projectId, [body.configurationId]);
    await requireIds(tx, 'service_collections', projectId, body.steps.map((s) => s.type === 'collection' ? s.collectionId : null));
    await requireIds(tx, 'git_repositories', projectId, [body.repositoryId]);
    if (!body.repositoryId && (body.onCommit || body.onPullRequest || body.reportStatus)) throw new BadRequestException('Choose the repository first.');
    const steps = body.steps.map((s): Step => s.type === 'browser' ? { type: 'browser', ...(s.tag && { tag: s.tag }) } : s.type === 'java' ? { type: 'java', ...(s.suite && { suite: s.suite }) } : s.type === 'security' ? { type: 'security', scan: s.scan! } : { type: 'collection', collectionId: s.collectionId! });
    if (steps.some((s) => s.type === 'security' && s.scan === 'repository') && !body.repositoryId) throw new BadRequestException('Choose the repository that is scanned.');
    if (new Set(steps.map((s) => JSON.stringify(s))).size !== steps.length) throw new BadRequestException('The same tests are chosen twice.');
    return [body.name.trim(), body.environmentId, body.configurationId ?? null, JSON.stringify(steps), body.minPassRate, body.blockOnCritical, body.repositoryId ?? null, body.onCommit, body.onPullRequest, body.reportStatus, kind === 'production', req.actor.id];
  }
}
