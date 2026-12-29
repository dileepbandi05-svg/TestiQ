import {
  BadRequestException, Body, Controller, Get, GoneException, Headers, HttpCode, Inject, Param, NotFoundException, ParseUUIDPipe, Post, Query, StreamableFile, UnauthorizedException, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { RUN_SUITE, runSuite, type JavaSettings } from '../api-framework/run.js';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { rm } from 'node:fs/promises';
import { Public } from '../auth/auth.guard.js';
import { decryptSecret } from '../common/secrets.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Db, type JobOwner, type Tx } from '../db/db.service.js';
import { EvidenceStore, UPLOAD } from '../qa/evidence-store.js';
import { ApplicationMap, saveMap } from './explorer.controller.js';
import { AppStore } from '../services/android-apps.controller.js';
import { isServiceRun, serviceAccess, type ServiceSettings } from '../services/run.js';
import { ScanReport } from '../security/report.js';
import { saveScan, scanAccess, type ScanSettings } from '../security/scan.js';
import type { RunSettings } from './jobs.controller.js';
import { Live } from './live.js';
import { locate } from './locators.js';
import { CONFIG_FILE, playwrightConfig } from './playwright-config.js';
import { hashToken, newToken, sameToken } from './tokens.js';

export class WorkerHello {
  @IsString() @Matches(/^[\w.-]{1,100}$/)
  id: string;
  @IsString() @MaxLength(40)
  kind: string;
  @IsString() @MaxLength(40)
  version: string;
  @IsObject()
  capabilities: Record<string, unknown>;
}
export class ClaimJob {
  @IsUUID()
  jobId: string;
  @IsString() @Matches(/^[\w.-]{1,100}$/)
  worker: string;
}
export class LogLine {
  @IsString() @MaxLength(40)
  at: string;
  @IsIn(['system', 'stdout', 'stderr', 'console', 'network'])
  stream: string;
  @IsString() @MaxLength(20_000)
  message: string;
}
export class LocatorCandidate {
  @IsString() @MaxLength(1000)
  locator: string;
  @IsNumber() @Min(0) @Max(1)
  score: number;
  @IsString() @MaxLength(500)
  reason: string;
}
export class LocatorFailure {
  @IsString() @MaxLength(200)
  file: string;
  @IsInt() @Min(1)
  line: number;
  @IsString() @MaxLength(1000)
  locator: string;
  @IsArray() @ArrayMaxSize(3) @ValidateNested({ each: true }) @Type(() => LocatorCandidate)
  candidates: LocatorCandidate[];
}
export class ReportedCall {
  @IsIn(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'])
  method: string;
  @IsString() @MaxLength(500) @Matches(/^\//)
  path: string;
  @IsInt() @Min(100) @Max(599)
  status: number;
  @IsInt() @Min(0)
  durationMs: number;
}
export class ReportedResult {
  @IsString() @MaxLength(200)
  key: string;
  @IsString() @MaxLength(200)
  filePath: string;
  @IsString() @MaxLength(1000)
  title: string;
  @IsString() @MaxLength(40)
  browser: string;
  @IsIn(['running', 'passed', 'failed', 'timed_out', 'skipped', 'interrupted'])
  status: string;
  @IsInt() @Min(1)
  attempts: number;
  @IsInt() @Min(0)
  durationMs: number;
  @IsOptional() @IsString() @MaxLength(20_000)
  errorMessage?: string;
  @IsOptional() @IsString() @MaxLength(20_000)
  errorStack?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsObject({ each: true })
  steps?: { title: string; durationMs: number; error?: string }[];
  @IsOptional() @ValidateNested() @Type(() => LocatorFailure)
  locatorFailure?: LocatorFailure;
  /** Requests that a Java test sent. The path has placeholders instead of values. */
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => ReportedCall)
  calls?: ReportedCall[];
  /** Figures of a load test. */
  @IsOptional() @IsObject()
  metrics?: Record<string, unknown>;
}
export class RunnerReport {
  @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => LogLine)
  logs: LogLine[];
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ReportedResult)
  results: ReportedResult[];
}
export class RecordingResult {
  @IsString() @MaxLength(500_000)
  code: string;
  @IsArray() @ArrayMaxSize(1000) @IsObject({ each: true })
  actions: { text: string; expected?: string }[];
}
export class FinishJob {
  @IsIn(['completed', 'cancelled', 'error'])
  outcome: 'completed' | 'cancelled' | 'error';
  @IsOptional() @IsString() @MaxLength(20_000)
  error?: string;
  @IsOptional() @ValidateNested() @Type(() => RecordingResult)
  recording?: RecordingResult;
  @IsOptional() @ValidateNested() @Type(() => ApplicationMap)
  map?: ApplicationMap;
  @IsOptional() @ValidateNested() @Type(() => ScanReport)
  scan?: ScanReport;
}
export class EvidenceQuery {
  @IsOptional() @IsString() @MaxLength(200)
  resultKey?: string;
}

/** PostgreSQL text cannot hold the zero character, which programs do print. */
const text = (value: string | undefined): string => (value ?? '').replaceAll('\u0000', '');

/**
 * The runner side of a job. Workers claim a job with the worker secret and get a token for that job only.
 * nginx does not publish /worker, so claiming is possible only from inside the deployment.
 */
@ApiTags('Runners') @ApiSecurity('runner') @Public() @SkipThrottle()
@Controller()
export class RunnerController {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig, private readonly db: Db, private readonly live: Live, private readonly evidence: EvidenceStore,
    private readonly apps: AppStore,
  ) {}

  @Post('worker/hello') @HttpCode(204)
  async hello(@Headers('x-worker-token') token: string, @Body() body: WorkerHello): Promise<void> {
    this.requireWorker(token);
    await this.db.workerSeen(body.id, body.kind, body.version, body.capabilities);
  }

  /** `job` is null when it was cancelled or taken meanwhile. */
  @Post('worker/claim') @HttpCode(200)
  async claim(@Headers('x-worker-token') workerToken: string, @Body() body: ClaimJob) {
    this.requireWorker(workerToken);
    const token = newToken();
    const owner = await this.db.claimJob(body.jobId, body.worker, hashToken(token));
    if (!owner) return { job: null };
    this.live.job({ id: owner.id, projectId: owner.project_id, status: 'initializing' });
    return this.as(owner, async (tx) => {
      const { rows: [job] } = await tx.query<{
        number: number; type: string; settings: object; environment_id: string | null; name: string | null; base_url: string | null; login_url: string | null; auth_username: string | null; auth_password_enc: Buffer | null;
      }>(`SELECT j.number, j.type, j.settings, j.environment_id, e.name, e.base_url, e.login_url, e.auth_username, e.auth_password_enc
          FROM automation_jobs j LEFT JOIN environments e ON e.id = j.environment_id WHERE j.id = $1`, [owner.id]);
      const scan = job?.type === 'security.run' ? job.settings as ScanSettings : undefined;
      if (!job || (!job.environment_id && !scan?.repository && !scan?.image)) throw new GoneException('This job can no longer run.');
      const files: { path: string; content: string }[] = [];
      if (job.type === 'browser.run') {
        const settings = job.settings as RunSettings;
        files.push({ path: CONFIG_FILE, content: playwrightConfig(settings.configuration) }, ...(await tx.query<{ path: string; content: string }>(
          `SELECT f.path, v.content FROM jsonb_to_recordset($1::jsonb) AS f(id uuid, path text, version int) JOIN automation_file_versions v ON v.file_id = f.id AND v.version = f.version`,
          [JSON.stringify(settings.files)])).rows);
      }
      if (job.type === 'java.run') {
        const settings = job.settings as JavaSettings;
        files.push(...(await tx.query<{ path: string; content: string }>(
          `SELECT f.path, v.content FROM jsonb_to_recordset($1::jsonb) AS f(id uuid, path text, version int) JOIN automation_file_versions v ON v.file_id = f.id AND v.version = f.version`,
          [JSON.stringify(settings.files)])).rows, { path: RUN_SUITE, content: runSuite(settings) });
      }
      return {
        job: {
          id: owner.id, number: job.number, projectId: owner.project_id, type: job.type, settings: job.settings, token, files,
          environment: {
            name: job.name ?? '', baseUrl: job.base_url ?? '', loginUrl: job.login_url, username: job.auth_username,
            password: job.auth_password_enc && decryptSecret(job.auth_password_enc, this.config.encryptionKey, `environment:${job.environment_id}`),
          },
          ...((job.type === 'java.run' || isServiceRun(job.type) && job.type !== 'visual.run') && await serviceAccess(tx, job.environment_id!, job.settings as ServiceSettings, this.config.encryptionKey)),
          ...(scan && await scanAccess(tx, job.environment_id, scan, this.config.encryptionKey)),
        },
      };
    });
  }

  /** Progress, sent at least every five seconds. The answer says whether to stop. */
  @Post('runner/:jobId/report') @HttpCode(200)
  async report(@Headers('x-job-token') token: string, @Param('jobId', ParseUUIDPipe) jobId: string, @Body() body: RunnerReport): Promise<{ cancel: boolean }> {
    const owner = await this.owner(jobId, token);
    const { cancel, started, logs, results } = await this.as(owner, async (tx) => {
      const { rows: [job] } = await tx.query<{ cancel: boolean; started: boolean }>(
        `UPDATE automation_jobs j SET heartbeat_at = now(), status = 'running' FROM (SELECT id, status FROM automation_jobs WHERE id = $1 FOR UPDATE) before
         WHERE j.id = before.id RETURNING j.cancel_requested_at IS NOT NULL AS cancel, before.status <> 'running' AS started`, [jobId]);
      if (!job) throw new GoneException('This job can no longer report.');
      const { rows: logs } = await tx.query<{ id: number }>(
        `INSERT INTO execution_logs (job_id, project_id, at, stream, message)
         SELECT $1, $2, l.at, l.stream, l.message FROM jsonb_to_recordset($3::jsonb) AS l(at timestamptz, stream text, message text) RETURNING id::float8 AS id, at, stream, message`,
        [jobId, owner.project_id, JSON.stringify(body.logs.map((l) => ({ ...l, message: text(l.message) })))]);
      for (const result of body.results) await this.saveResult(tx, owner, result);
      return { ...job, logs, results: body.results.length };
    });
    if (started) this.live.job({ id: jobId, projectId: owner.project_id, status: 'running' });
    if (logs.length) this.live.toJob(jobId, 'logs', logs);
    if (results) this.live.toJob(jobId, 'results', results);
    return { cancel };
  }

  @Post('runner/:jobId/evidence') @UseInterceptors(FileInterceptor('file', UPLOAD))
  async upload(
    @Headers('x-job-token') token: string, @Param('jobId', ParseUUIDPipe) jobId: string, @Query() q: EvidenceQuery, @UploadedFile() file?: Express.Multer.File,
  ): Promise<{ id: string }> {
    if (!file) throw new BadRequestException('Choose a file.');
    const owner = await this.owner(jobId, token).catch(async (e: unknown) => { await rm(file.path, { force: true }); throw e; });
    return this.evidence.save(owner.project_id, owner.created_by, { jobId }, file, (save) => this.as(owner, async (tx) => {
      const { id } = await save(tx, q.resultKey
        ? (await tx.query<{ id: string }>('SELECT id FROM automation_results WHERE job_id = $1 AND key = $2', [jobId, q.resultKey])).rows[0]?.id : undefined);
      return { id };
    }));
  }

  /**
   * A link to the app of an Android run, valid for ten minutes. Appium fetches the file itself and cannot send a header, so the
   * link carries its own random key.
   */
  @Post('runner/:jobId/app') @HttpCode(200)
  async appLink(@Headers('x-job-token') token: string, @Param('jobId', ParseUUIDPipe) jobId: string): Promise<{ url: string }> {
    const owner = await this.owner(jobId, token);
    const { rows: [row] } = await this.as(owner, (tx) => tx.query<{ id: string }>(
      `SELECT a.id FROM automation_jobs j JOIN android_apps a ON a.id::text = j.settings->'app'->>'id' AND a.project_id = j.project_id AND a.file_name IS NOT NULL WHERE j.id = $1`, [jobId]));
    if (!row) throw new NotFoundException('This build of the app was deleted.');
    const now = Date.now();
    for (const [key, link] of this.links) if (link.until < now) this.links.delete(key);
    const key = newToken();
    this.links.set(key, { projectId: owner.project_id, id: row.id, until: now + 10 * 60_000 });
    return { url: `${this.config.publicUrl}/api/v1/runner-apps/${key}/app.apk` };
  }
  private readonly links = new Map<string, { projectId: string; id: string; until: number }>();

  @Get('runner-apps/:key/app.apk')
  async app(@Param('key') key: string): Promise<StreamableFile> {
    const link = this.links.get(key);
    if (!link || link.until < Date.now()) throw new NotFoundException('This link is not valid any more.');
    return this.apps.open(link.projectId, link.id);
  }

  /** The approved picture of a page test for the environment of this job. */
  @Get('runner/:jobId/baselines/:testId')
  async baseline(@Headers('x-job-token') token: string, @Param('jobId', ParseUUIDPipe) jobId: string, @Param('testId', ParseUUIDPipe) testId: string): Promise<StreamableFile> {
    const owner = await this.owner(jobId, token);
    const { rows: [row] } = await this.as(owner, (tx) => tx.query<{ id: string; file_name: string; content_type: string }>(
      `SELECT e.id, e.file_name, e.content_type FROM automation_jobs j JOIN visual_baselines b ON b.environment_id = j.environment_id AND b.project_id = j.project_id JOIN test_evidence e ON e.id = b.evidence_id
       WHERE j.id = $1 AND b.test_id = $2`, [jobId, testId]));
    if (!row) throw new NotFoundException('No picture is approved for this test and environment.');
    return this.evidence.open(owner.project_id, row.id, row);
  }

  /** Ends the job. The status follows from the reported results, so a runner cannot simply claim success. */
  @Post('runner/:jobId/finish') @HttpCode(200)
  async finish(@Headers('x-job-token') token: string, @Param('jobId', ParseUUIDPipe) jobId: string, @Body() body: FinishJob): Promise<{ status: string }> {
    const owner = await this.owner(jobId, token);
    const status = await this.as(owner, async (tx) => {
      const { rows: [job] } = await tx.query<{ type: string; expected: number | null }>(`SELECT type, jsonb_array_length(settings->'tests') AS expected FROM automation_jobs WHERE id = $1 FOR UPDATE`, [jobId]);
      if (!job) throw new GoneException('This job can no longer report.');
      let status: string = body.outcome;
      let error = text(body.error);
      await tx.query(`UPDATE automation_results SET status = 'interrupted' WHERE job_id = $1 AND status = 'running'`, [jobId]);
      if (job.type === 'browser.record' && body.recording) {
        await tx.query('UPDATE browser_sessions SET code = $2, actions = $3 WHERE job_id = $1', [jobId, text(body.recording.code), text(JSON.stringify(body.recording.actions))]);
      }
      if (body.outcome === 'completed') {
        if (['browser.run', 'java.run'].includes(job.type)) {
          const { rows } = await tx.query<{ status: string }>('SELECT status FROM automation_results WHERE job_id = $1', [jobId]);
          ({ status, error } = runOutcome(rows.map((r) => r.status), error));
          await this.recordExecutions(tx, owner);
        } else if (isServiceRun(job.type)) {
          const { rows } = await tx.query<{ status: string }>('SELECT status FROM automation_results WHERE job_id = $1', [jobId]);
          if (rows.length !== job.expected) error ||= 'Some tests of this run have no result.';
          ({ status, error } = runOutcome(rows.map((r) => r.status), error));
          await this.recordServiceExecutions(tx, owner);
        } else if (job.type === 'security.run') {
          if (!body.scan) throw new BadRequestException('A scan ends with its findings.');
          status = await saveScan(tx, owner, body.scan);
          error = '';
        } else {
          status = error ? 'error' : 'passed';
          if (job.type === 'browser.explore' && !error) {
            if (!body.map) throw new BadRequestException('An exploration ends with a map.');
            await saveMap(tx, owner, body.map);
          }
        }
      }
      await tx.query('UPDATE automation_jobs SET status = $2, error = $3, finished_at = now(), heartbeat_at = now() WHERE id = $1', [jobId, status, error]);
      return status;
    });
    this.live.job({ id: jobId, projectId: owner.project_id, status });
    return { status };
  }

  private async saveResult(tx: Tx, owner: JobOwner, r: ReportedResult): Promise<void> {
    const { rows: [saved] } = await tx.query<{ id: string; file_id: string | null }>(
      `INSERT INTO automation_results AS a (job_id, project_id, key, file_id, file_path, title, browser, status, attempts, duration_ms, error_message, error_stack, steps, metrics)
       VALUES ($1, $2, $3, (SELECT f.id FROM automation_files f JOIN automation_jobs j ON j.id = $1 AND j.type IN ('browser.run', 'java.run') WHERE f.project_id = $2 AND f.path = $4), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (job_id, key) DO UPDATE SET status = excluded.status, attempts = excluded.attempts, duration_ms = excluded.duration_ms,
         error_message = excluded.error_message, error_stack = excluded.error_stack, steps = excluded.steps, metrics = excluded.metrics
       RETURNING id, file_id`,
      [owner.id, owner.project_id, r.key, r.filePath, text(r.title), r.browser, r.status, r.attempts, r.durationMs, text(r.errorMessage), text(r.errorStack), text(JSON.stringify(r.steps ?? [])), r.metrics ? JSON.stringify(r.metrics) : null]);
    if (r.calls) {
      await tx.query('DELETE FROM api_calls WHERE result_id = $1', [saved!.id]);
      await tx.query(`INSERT INTO api_calls (project_id, job_id, result_id, method, path, status, duration_ms) SELECT $1, $2, $3, c.method, c.path, c.status, c."durationMs" FROM jsonb_to_recordset($4::jsonb) AS c(method text, path text, status int, "durationMs" int)`,
        [owner.project_id, owner.id, saved!.id, JSON.stringify(r.calls)]);
    }
    const failure = r.locatorFailure;
    if (!failure?.candidates.length) return;
    let { rows: [file] } = await tx.query<{ id: string; version: number; content: string }>(
      `SELECT f.id, v.version, v.content FROM automation_jobs j, jsonb_to_recordset(j.settings->'files') AS s(id uuid, path text, version int)
         JOIN automation_files f ON f.id = s.id JOIN automation_file_versions v ON v.file_id = s.id AND v.version = s.version
       WHERE j.id = $1 AND s.path = $2 AND NOT j.settings @? '$.files[*].localChanges'`, [owner.id, failure.file]);
    let at = file && locate(file.content, failure.line, failure.locator);
    if (file && !at) {
      // With page objects the failing line is in shared code, and the locator stands in the folder locators. Only a single match is certain.
      const { rows } = await tx.query<{ id: string; version: number; content: string }>(
        `SELECT f.id, v.version, v.content FROM automation_jobs j, jsonb_to_recordset(j.settings->'files') AS s(id uuid, path text, version int)
           JOIN automation_files f ON f.id = s.id JOIN automation_file_versions v ON v.file_id = s.id AND v.version = s.version WHERE j.id = $1 AND s.path LIKE 'locators/%.ts'`, [owner.id]);
      const places = rows.flatMap((l) => { const place = locate(l.content, 0, failure.locator); return place ? [{ l, place }] : []; });
      const checks = /\bexpect\s*\(/.test(file.content.split('\n')[failure.line - 1] ?? '');
      if (places.length === 1) { file = places[0]!.l; at = { ...places[0]!.place, inAssertion: checks }; }
    }
    if (!file || !at) return;
    for (const c of failure.candidates) {
      await tx.query(
        `INSERT INTO locator_recommendations (project_id, job_id, result_id, file_id, file_version, line, old_locator, new_locator, score, reason, in_assertion)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
         WHERE NOT EXISTS (SELECT 1 FROM locator_recommendations WHERE job_id = $2 AND file_id = $4 AND line = $6 AND old_locator = $7 AND new_locator = $8)`,
        [owner.project_id, owner.id, saved!.id, file.id, file.version, at.line, at.text, text(c.locator), c.score, text(c.reason), at.inAssertion]);
    }
  }

  /** Gives every linked test case a test execution with the real outcome over all browsers. TC-12 in the title of a test links that test, otherwise the link of its file counts. Runs with local changes tested something else. */
  private async recordExecutions(tx: Tx, owner: JobOwner): Promise<void> {
    await tx.query(
      `INSERT INTO test_executions (project_id, test_case_id, title, preconditions, test_data, kind, environment_id, job_id, status, browser_device, comment, executed_by, created_by, started_at, finished_at)
       SELECT j.project_id, c.id, c.title, c.preconditions, c.test_data, j.kind, j.environment_id, j.id,
         CASE WHEN bool_or(r.status IN ('failed', 'timed_out', 'interrupted')) THEN 'failed' WHEN bool_or(r.status = 'passed') THEN 'passed' ELSE 'skipped' END,
         string_agg(DISTINCT r.browser, ', '), 'Automated run ' || j.number || ', ' || f.path, j.created_by, j.created_by, j.started_at, now()
       FROM automation_jobs j JOIN automation_results r ON r.job_id = j.id AND r.browser <> 'sign-in' JOIN automation_files f ON f.id = r.file_id
         JOIN test_cases c ON c.project_id = j.project_id AND CASE WHEN r.title ~ '\\mTC-\\d{1,9}\\M'
           THEN c.number IN (SELECT m[1]::int FROM regexp_matches(r.title, '\\mTC-(\\d{1,9})\\M', 'g') m) ELSE c.id = f.test_case_id END
       WHERE j.id = $1 AND NOT j.settings @? '$.files[*].localChanges' GROUP BY j.id, c.id, f.id`, [owner.id]);
  }

  /** The same for the tests of a collection, whose results carry the id of the test as their key. */
  private async recordServiceExecutions(tx: Tx, owner: JobOwner): Promise<void> {
    await tx.query(
      `INSERT INTO test_executions (project_id, test_case_id, title, preconditions, test_data, kind, environment_id, job_id, status, browser_device, comment, executed_by, created_by, started_at, finished_at)
       SELECT j.project_id, c.id, c.title, c.preconditions, c.test_data, j.kind, j.environment_id, j.id,
         CASE WHEN bool_and(r.status = 'passed') THEN 'passed' ELSE 'failed' END, '', left('Automated run ' || j.number || ', ' || string_agg(r.title, ', ' ORDER BY t.position), 1000), j.created_by, j.created_by, j.started_at, now()
       FROM automation_jobs j JOIN automation_results r ON r.job_id = j.id JOIN service_tests t ON t.id::text = r.key AND t.project_id = j.project_id JOIN test_cases c ON c.id = t.test_case_id
       WHERE j.id = $1 GROUP BY j.id, c.id`, [owner.id]);
  }

  private requireWorker(token: string | undefined): void {
    if (!sameToken(token, this.config.workerToken)) throw new UnauthorizedException('The worker token is not valid.');
  }
  private async owner(jobId: string, token: string | undefined): Promise<JobOwner> {
    const owner = token ? await this.db.jobByToken(jobId, hashToken(token)) : undefined;
    if (!owner) throw new GoneException('This job is finished, or the token does not belong to it.');
    return owner;
  }
  /** A job can do at most what the person who requested it may do. */
  private as<T>(owner: JobOwner, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.as(owner.created_by, work);
  }
}

/** Passed needs at least one test that really passed, and none that did not. */
export function runOutcome(results: string[], error: string): { status: string; error: string } {
  if (results.some((s) => s !== 'passed' && s !== 'skipped')) return { status: 'failed', error };
  if (error) return { status: 'error', error };
  if (!results.length) return { status: 'error', error: 'No test ran.' };
  if (!results.includes('passed')) return { status: 'error', error: 'Every test was skipped, so nothing was checked.' };
  return { status: 'passed', error: '' };
}
