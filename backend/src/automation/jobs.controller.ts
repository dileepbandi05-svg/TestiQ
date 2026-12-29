import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { createHash } from 'node:crypto';
import { RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { found, paginate, ProjectScope } from '../qa/project-scope.js';
import { frameworkOf } from '../framework/framework.controller.js';
import { isServiceRun, planServiceRun, SERVICE_KINDS, type ServiceSettings } from '../services/run.js';
import { classOf, planJavaRun, type JavaSettings } from '../api-framework/run.js';
import { JobStarter, planBrowserRun } from './job-starter.js';
import { Live } from './live.js';
import { CONFIG_FILE, playwrightConfig, type BrowserConfiguration } from './playwright-config.js';
import { configurationOf, createScript, CreateScript } from './scripts.controller.js';

const KINDS = ['smoke', 'sanity', 'regression', 'functional', 'negative', 'release', 'retest'];

class JobTarget {
  @IsUUID()
  environmentId: string;
  /** Required for production environments, which only an Admin Tester can use. */
  @IsOptional() @IsBoolean()
  confirmProduction?: boolean;
}
export class LocalFile {
  @IsString() @MaxLength(200)
  path: string;
  /** SHA-256 of the content with \n line ends. */
  @Matches(/^[0-9a-f]{64}$/)
  sha256: string;
  @IsBoolean()
  run: boolean;
}
export class StartRun extends JobTarget {
  /** Tests to run. Without it, every approved test, or those with the tag. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique() @IsUUID(undefined, { each: true })
  scriptIds?: string[];
  @IsOptional() @IsString() @MaxLength(40)
  tag?: string;
  @IsOptional() @IsUUID()
  configurationId?: string;
  @IsOptional() @IsIn(KINDS)
  kind?: string;
  /** 'local' runs on the requester's computer: the answer holds a job token for its runner. */
  @IsOptional() @IsIn(['worker', 'local'])
  runner?: 'worker' | 'local';
  @IsOptional() @IsIn(['dashboard', 'editor'])
  origin?: string;
  /** Only for local runs: the files as they are on that computer, instead of scriptIds or tag for the selection. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => LocalFile)
  localFiles?: LocalFile[];
  /** Runs only the tests with these full titles. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsString({ each: true }) @MaxLength(1000, { each: true })
  titles?: string[];
}
export class StartServiceRun extends JobTarget {
  /** A collection of API, database, performance or visual tests. */
  @IsUUID()
  collectionId: string;
  /** Without it, every test of the collection. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique() @IsUUID(undefined, { each: true })
  testIds?: string[];
  @IsOptional() @IsIn(KINDS)
  kind?: string;
}
export class StartExploration extends JobTarget {
  @IsInt() @Min(1) @Max(300)
  maxPages: number = 50;
  @IsInt() @Min(1) @Max(10)
  maxDepth: number = 5;
  /** Uses the environment's login address and test account. */
  @IsBoolean()
  signIn: boolean = false;
  /** The application version, e.g. 2.4.0 */
  @IsOptional() @IsString() @MaxLength(80)
  label?: string;
}
export class StartRecording extends JobTarget {
  /** Path below the environment's address, e.g. /members */
  @IsOptional() @IsString() @MaxLength(500) @Matches(/^\/(?!\/)/, { message: 'The start path must begin with one slash.' })
  startPath?: string;
}
export class SaveRecording {
  @IsString() @MaxLength(200) @Matches(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.spec\.ts$/, { message: 'Use a path such as tests/login.spec.ts' })
  path: string;
  @IsString() @MinLength(1) @MaxLength(500_000)
  content: string;
  /** Also creates a draft test case with one step per recorded action. */
  @IsOptional() @IsString() @MinLength(1) @MaxLength(300)
  testCaseTitle?: string;
}
export class RerunJob {
  @IsOptional() @IsBoolean()
  failedOnly?: boolean;
}
export class JobQuery extends PageQuery {
  @IsOptional() @IsIn(['queued', 'initializing', 'running', 'passed', 'failed', 'cancelled', 'error'])
  status?: string;
  @IsOptional() @IsIn(['browser.run', 'browser.record', 'browser.explore', 'java.run', ...SERVICE_KINDS.map((kind) => `${kind}.run`)])
  type?: string;
  /** All types of one area. */
  @IsOptional() @IsIn(['browser', 'java', ...SERVICE_KINDS])
  area?: string;
  @IsOptional() @IsIn(KINDS)
  kind?: string;
}
export class LogQuery {
  /** Only lines after this id. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  after?: number;
}
export class JobView {
  id: string; number: number; type: string; title: string; kind: string; status: string; runner: string; origin: string; environmentName: string | null; workerId: string | null;
  error: string; cancelRequested: boolean; createdBy: string | null; createdById: string; createdAt: Date; startedAt: Date | null; finishedAt: Date | null;
  passed: number; failed: number; skipped: number; total: number;
}

/** What a load test measured. Times in ms, `errors` in percent, `throughput` in requests per second. */
export interface LoadMetrics {
  users: number; requests: number; failed: number; average: number | null; median: number | null; p95: number | null; p99: number | null; max: number | null; errors: number | null; throughput: number;
  series?: { second: number; throughput: number; failed: number; p95: number | null }[];
}

/** `localChanges`: the content that ran is not the stored version. Files the server does not know have no id. */
export interface RunFile { id: string | null; path: string; version: number; run: boolean; localChanges?: true }
export interface RunSettings {
  configuration: BrowserConfiguration;
  /** The versions that run. Later edits do not change a waiting job. */
  files: RunFile[];
  /** Full titles, when only some tests of the files run. */
  titles?: string[];
  /** Reports made of the whole run: html, allure. */
  reports?: string[];
}

const JOB = `SELECT j.id, j.number, j.type, j.title, j.kind, j.status, j.runner, j.origin, n.name AS "environmentName", j.worker_id AS "workerId", j.error,
  j.cancel_requested_at IS NOT NULL AS "cancelRequested", u.display_name AS "createdBy", j.created_by AS "createdById", j.created_at AS "createdAt", j.started_at AS "startedAt", j.finished_at AS "finishedAt",
  r.passed, r.failed, r.skipped, r.total
  FROM automation_jobs j LEFT JOIN environments n ON n.id = j.environment_id LEFT JOIN users u ON u.id = j.created_by
  LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE status = 'passed')::int AS passed, count(*) FILTER (WHERE status IN ('failed', 'timed_out'))::int AS failed,
    count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*)::int AS total FROM automation_results WHERE job_id = j.id) r ON true`;

@ApiTags('Automation jobs') @ApiBearerAuth()
@Controller('projects/:projectId/jobs')
export class JobsController {
  constructor(private readonly scope: ProjectScope, private readonly jobs: JobStarter, private readonly live: Live) {}

  @Get() @RequirePermission('automation.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: JobQuery): Promise<Page<JobView>> {
    return this.scope.read(req, projectId, (tx) => paginate<JobView>(tx,
      `${JOB} WHERE j.project_id = $1 AND ($2::text IS NULL OR j.status = $2) AND ($3::text IS NULL OR j.type = $3) AND ($4::text IS NULL OR j.kind = $4) AND ($5::text IS NULL OR j.title ILIKE $5) AND ($6::text IS NULL OR split_part(j.type, '.', 1) = $6)`,
      [projectId, q.status ?? null, q.type ?? null, q.kind ?? null, likePattern(q.search), q.area ?? null], 'number DESC', q));
  }

  /** Workers that reported in the last minute. */
  @Get('workers') @RequirePermission('automation.view')
  workers(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<{ id: string; kind: string; version: string; capabilities: Record<string, unknown>; lastSeenAt: Date }>(
      `SELECT id, kind, version, capabilities, last_seen_at AS "lastSeenAt" FROM automation_workers WHERE last_seen_at > now() - interval '1 minute' ORDER BY id`)).rows);
  }

  @Get(':id') @RequirePermission('automation.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const job = found((await tx.query<JobView & { settings: Record<string, unknown>; deviceName: string | null; pipelineRunId: string | null; pipelineRunNumber: number | null }>(
        `SELECT v.*, x.settings, e.device_name AS "deviceName", x.pipeline_run_id AS "pipelineRunId", g.number AS "pipelineRunNumber" FROM (${JOB} WHERE j.project_id = $1 AND j.id = $2) v JOIN automation_jobs x ON x.id = v.id
         LEFT JOIN local_agents a ON a.id = x.agent_id LEFT JOIN editor_integrations e ON e.id = a.editor_id LEFT JOIN ci_cd_pipeline_runs g ON g.id = x.pipeline_run_id`, [projectId, id])).rows[0], 'Run');
      const events = await tx.query<{ status: string; at: Date }>('SELECT status, at FROM test_execution_events WHERE job_id = $1 ORDER BY id', [id]);
      const results = await tx.query<{
        id: string; fileId: string | null; filePath: string; title: string; browser: string; status: string; attempts: number; durationMs: number;
        errorMessage: string; errorStack: string; steps: { title: string; durationMs: number; error?: string }[];
        calls: { method: string; path: string; status: number; durationMs: number }[];
        metrics: LoadMetrics | null; before: { number: number; metrics: LoadMetrics } | null; isBaseline: boolean;
      }>(`SELECT id, file_id AS "fileId", file_path AS "filePath", title, browser, status, attempts, duration_ms AS "durationMs", error_message AS "errorMessage", error_stack AS "errorStack", steps, metrics,
            coalesce((SELECT jsonb_agg(jsonb_build_object('method', c.method, 'path', c.path, 'status', c.status, 'durationMs', c.duration_ms) ORDER BY c.id) FROM api_calls c WHERE c.result_id = r.id), '[]') AS calls,
            CASE WHEN metrics IS NOT NULL THEN (SELECT jsonb_build_object('number', j.number, 'metrics', b.metrics - 'series') FROM automation_results b JOIN automation_jobs j ON j.id = b.job_id JOIN automation_jobs own ON own.id = r.job_id
              WHERE b.project_id = r.project_id AND b.key = r.key AND b.metrics IS NOT NULL AND j.environment_id = own.environment_id AND j.number < own.number ORDER BY j.number DESC LIMIT 1) END AS before,
            EXISTS (SELECT 1 FROM visual_baselines v JOIN test_evidence e ON e.id = v.evidence_id WHERE e.result_id = r.id) AS "isBaseline"
          FROM automation_results r WHERE job_id = $1 ORDER BY file_path, title, browser, key`, [id]);
      const recommendations = await tx.query<{
        id: string; resultId: string; fileId: string; filePath: string; line: number; oldLocator: string; newLocator: string; score: number; reason: string; inAssertion: boolean; status: string;
      }>(`SELECT id, result_id AS "resultId", file_id AS "fileId", (SELECT path FROM automation_files f WHERE f.id = file_id) AS "filePath", line, old_locator AS "oldLocator", new_locator AS "newLocator", score, reason, in_assertion AS "inAssertion", status
          FROM locator_recommendations WHERE job_id = $1 ORDER BY score DESC`, [id]);
      const executions = await tx.query<{ id: string; number: number; title: string; status: string }>(
        'SELECT id, number, title, status FROM test_executions WHERE job_id = $1 ORDER BY number', [id]);
      const recording = await tx.query<{ startUrl: string; code: string; actions: { text: string }[]; fileId: string | null }>(
        'SELECT start_url AS "startUrl", code, actions, file_id AS "fileId" FROM browser_sessions WHERE job_id = $1', [id]);
      const map = await tx.query<{ id: string }>('SELECT id FROM application_versions WHERE job_id = $1', [id]);
      return {
        ...job, events: events.rows, results: results.rows, recommendations: recommendations.rows, executions: executions.rows,
        recording: recording.rows[0] ?? null, applicationVersionId: map.rows[0]?.id ?? null,
      };
    });
  }

  @Get(':id/logs') @RequirePermission('automation.view')
  logs(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Query() q: LogQuery) {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<{ id: number; at: Date; stream: string; message: string }>(
      'SELECT id::float8 AS id, at, stream, message FROM execution_logs WHERE project_id = $1 AND job_id = $2 AND id > $3 ORDER BY execution_logs.id LIMIT 5000', [projectId, id, q.after ?? 0])).rows);
  }

  @Post('runs') @RequirePermission('automation.run')
  async run(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: StartRun): Promise<{ id: string; token?: string }> {
    if (body.scriptIds && body.tag) throw new BadRequestException('Give either scriptIds or tag.');
    if (body.localFiles && body.runner !== 'local') throw new BadRequestException('localFiles is only for local runs.');
    const kind = body.kind ?? (KINDS.includes(body.tag ?? '') ? body.tag! : 'functional');
    return this.jobs.start(req, projectId, 'browser.run', body, { kind, runner: body.runner, origin: body.origin }, async (tx) => {
      if (body.localFiles) return localRun(tx, projectId, body.localFiles, await configurationOf(tx, projectId, body.configurationId), body.titles);
      return planBrowserRun(tx, projectId, body);
    });
  }

  /** Runs the tests of a collection. */
  @Post('service-runs') @RequirePermission('automation.run')
  async serviceRun(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: StartServiceRun): Promise<{ id: string }> {
    const { kind } = await this.scope.read(req, projectId, async (tx) => found((await tx.query<{ kind: string }>(
      'SELECT kind FROM service_collections WHERE project_id = $1 AND id = $2', [projectId, body.collectionId])).rows[0], 'Collection'));
    return this.jobs.start(req, projectId, `${kind}.run`, body, { kind: body.kind }, (tx) => planServiceRun(tx, projectId, body.environmentId, body.collectionId, body.testIds));
  }

  /** Runs the same tests again with their current versions, or only those that failed. Tests of a collection always run together, since they can build on each other. */
  @Post(':id/rerun') @RequirePermission('automation.run')
  async rerun(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: RerunJob): Promise<{ id: string }> {
    const before = await this.scope.read(req, projectId, async (tx) => found((await tx.query<{ environment_id: string | null; kind: string; type: string; settings: RunSettings; production: boolean }>(
      `SELECT j.environment_id, j.kind, j.type, j.settings, e.kind = 'production' AS production FROM automation_jobs j LEFT JOIN environments e ON e.id = j.environment_id
       WHERE j.project_id = $1 AND j.id = $2 AND j.type LIKE '%.run'`, [projectId, id])).rows[0], 'Run'));
    if (!before.environment_id) throw new ConflictException('The environment of this run was deleted. Start a new run.');
    if (before.production) throw new ConflictException('Start production runs from the run form, which asks for confirmation.');
    if (before.type === 'security.run') throw new ConflictException('Start a scan again on the page Security Testing.');
    if (isServiceRun(before.type)) {
      const { collectionId, tests } = before.settings as unknown as ServiceSettings;
      return this.jobs.start(req, projectId, before.type, { environmentId: before.environment_id }, { kind: before.kind }, async (tx) => {
        const { rows } = await tx.query<{ id: string; ran: boolean }>('SELECT id, id = ANY($2::uuid[]) AS ran FROM service_tests WHERE collection_id = $1', [collectionId, tests.map((t) => t.id)]);
        const ran = rows.filter((r) => r.ran).map((r) => r.id);
        if (!ran.length) throw new ConflictException('These tests were deleted.');
        return planServiceRun(tx, projectId, before.environment_id!, collectionId, ran.length === rows.length ? undefined : ran);
      });
    }
    if (before.type === 'java.run') {
      const { files, only, suite, suiteFile } = before.settings as unknown as JavaSettings;
      return this.jobs.start(req, projectId, before.type, { environmentId: before.environment_id }, { kind: before.kind }, async (tx) => {
        if (body.failedOnly) {
          const { rows } = await tx.query<{ file_path: string; title: string }>(
            `SELECT DISTINCT file_path, title FROM automation_results WHERE job_id = $1 AND status IN ('failed', 'timed_out', 'interrupted') AND title !~ '^Preparation: '`, [id]);
          if (rows.length) return planJavaRun(tx, projectId, { only: rows.map((r) => ({ class: classOf(r.file_path), title: r.title })) }, false);
          // Only a preparation failed: then the whole classes run again.
          if (!(await tx.query(`SELECT 1 FROM automation_results WHERE job_id = $1 AND status IN ('failed', 'timed_out', 'interrupted')`, [id])).rowCount) throw new ConflictException('No test failed in this run.');
        }
        const { rows } = await tx.query<{ id: string; path: string }>(`SELECT id, path FROM automation_files WHERE project_id = $1 AND status <> 'archived' AND (id = ANY($2::uuid[]) OR path = $3)`, [projectId, files.filter((f) => f.run && f.id).map((f) => f.id), suiteFile]);
        const suiteFileId = rows.find((r) => r.path === suiteFile)?.id;
        const scriptIds = rows.filter((r) => r.path !== suiteFile).map((r) => r.id);
        if (!scriptIds.length) throw new ConflictException('These tests are archived, or exist only on the computer that ran them.');
        return planJavaRun(tx, projectId, only ? { only } : suiteFileId ? { suiteFileId } : { scriptIds, suite }, false);
      });
    }
    return this.jobs.start(req, projectId, 'browser.run', { environmentId: before.environment_id }, { kind: before.kind }, async (tx) => {
      const failed = body.failedOnly ? (await tx.query<{ file_path: string; title: string }>(
        `SELECT DISTINCT file_path, title FROM automation_results WHERE job_id = $1 AND status IN ('failed', 'timed_out', 'interrupted')`, [id])).rows : null;
      if (failed && !failed.length) throw new ConflictException('No test failed in this run.');
      const wanted = new Set(before.settings.files.filter((f) => f.id && f.run && (!failed || failed.some((r) => r.file_path === f.path))).map((f) => f.id));
      const { rows: files } = await tx.query<{ id: string; path: string; version: number }>(
        `SELECT id, path, version FROM automation_files WHERE project_id = $1 AND status <> 'archived' AND engine = 'playwright' ORDER BY path`, [projectId]);
      const settings: RunSettings = {
        configuration: before.settings.configuration, reports: (await frameworkOf(tx, projectId)).reports, files: files.map((f) => ({ ...f, run: wanted.has(f.id) })),
        ...(failed && { titles: [...new Set(failed.map((r) => r.title))] }),
      };
      const run = settings.files.filter((f) => f.run);
      if (!run.length) throw new ConflictException('These scripts are archived, or exist only on the computer that ran them.');
      return { title: failed ? `${settings.titles!.length} failed tests again` : run.length === 1 ? run[0]!.path : `${run.length} tests`, settings: { ...settings } };
    });
  }

  @Post('explorations') @RequirePermission('automation.run')
  async explore(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: StartExploration): Promise<{ id: string }> {
    return this.jobs.start(req, projectId, 'browser.explore', body, {}, async (_, environment) => {
      if (body.signIn && !(environment.login_url && environment.auth_username && environment.has_password)) {
        throw new BadRequestException('Add a login address, user name and password to this environment first.');
      }
      return { title: `Explore ${environment.name}`, settings: { maxPages: body.maxPages, maxDepth: body.maxDepth, signIn: body.signIn, label: body.label ?? '' } };
    });
  }

  @Post('recordings') @RequirePermission('automation.manage')
  async record(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: StartRecording): Promise<{ id: string }> {
    return this.jobs.start(req, projectId, 'browser.record', body, {}, async (_, environment) => {
      const startUrl = new URL(body.startPath ?? environment.base_url, environment.base_url).href;
      return { title: `Record ${startUrl}`, settings: { startUrl, width: 1280, height: 720 }, recordingUrl: startUrl };
    });
  }

  /** Saves the reviewed code of a finished recording as a draft script. */
  @Post(':id/recording/script') @RequirePermission('automation.manage')
  saveRecording(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: SaveRecording): Promise<{ id: string; testCaseId: string | null }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const session = found((await tx.query<{ actions: { text: string }[]; finished: boolean }>(
        `SELECT s.actions, j.finished_at IS NOT NULL AS finished FROM browser_sessions s JOIN automation_jobs j ON j.id = s.job_id WHERE s.project_id = $1 AND s.job_id = $2`, [projectId, id])).rows[0], 'Recording');
      if (!session.finished) throw new ConflictException('Stop the recording first.');
      let testCaseId: string | null = null;
      if (body.testCaseTitle) {
        testCaseId = (await tx.query<{ id: string }>('INSERT INTO test_cases (project_id, title, created_by) VALUES ($1, $2, $3) RETURNING id', [projectId, body.testCaseTitle, req.actor.id])).rows[0]!.id;
        await tx.query(
          `INSERT INTO test_steps (test_case_id, project_id, position, action, expected_result)
           SELECT $1, $2, o, a->>'text', coalesce(a->>'expected', '') FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY t(a, o)`, [testCaseId, projectId, JSON.stringify(session.actions)]);
        await log('test_case.created', testCaseId, { from: 'recording' });
      }
      const script: CreateScript = { path: body.path, content: body.content, testCaseId };
      const fileId = await createScript(tx, projectId, req.actor.id, { ...script, source: 'recorder' });
      await tx.query('UPDATE browser_sessions SET file_id = $2 WHERE job_id = $1', [id, fileId]);
      await log('script.created', fileId, { path: body.path, source: 'recorder', recording: id });
      return { id: fileId, testCaseId };
    });
  }

  /** A waiting job ends at once. A running one ends when its runner has stopped the browsers. */
  @Post(':id/cancel') @HttpCode(200) @RequirePermission('automation.run')
  async cancel(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<{ status: string }> {
    const status = await this.scope.write(req, projectId, async (tx, log) => {
      const job = found((await tx.query<{ status: string }>(
        `UPDATE automation_jobs SET cancel_requested_at = coalesce(cancel_requested_at, now()), status = CASE status WHEN 'queued' THEN 'cancelled' ELSE status END,
           finished_at = CASE status WHEN 'queued' THEN now() END WHERE project_id = $1 AND id = $2 RETURNING status`, [projectId, id])).rows[0], 'Run');
      await log('job.cancelled', id, { status: job.status });
      return job.status;
    });
    this.live.job({ id, projectId, status });
    return { status };
  }
}

export const contentHash = (content: string): string => createHash('sha256').update(content.replaceAll('\r\n', '\n')).digest('hex');

/** Compares what is about to run on the tester's computer with the stored versions, so the run says what it really tested. */
async function localRun(tx: Tx, projectId: string, local: LocalFile[], configuration: BrowserConfiguration, titles?: string[]): Promise<{ title: string; settings: RunSettings }> {
  const stored = new Map((await tx.query<{ id: string; path: string; version: number; content: string }>(
    `SELECT id, path, version, content FROM automation_files WHERE project_id = $1 AND status <> 'archived'`, [projectId])).rows.map((f) => [f.path, f]));
  const files = local.map(({ path, sha256, run }): RunFile => {
    const known = stored.get(path);
    const content = path === CONFIG_FILE ? playwrightConfig(configuration) : known?.content;
    const same = content !== undefined && contentHash(content) === sha256;
    return { id: known?.id ?? null, path, version: known?.version ?? 0, run, ...(!same && { localChanges: true as const }) };
  });
  const run = files.filter((f) => f.run);
  if (!run.length) throw new BadRequestException('Choose at least one test.');
  return { title: titles?.length === 1 ? titles[0]!.slice(0, 300) : run.length === 1 ? run[0]!.path : `${run.length} test files`, settings: { configuration, files, ...(titles && { titles }) } };
}
