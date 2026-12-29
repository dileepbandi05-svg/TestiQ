import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { found, paginate, ProjectScope, requireIds } from '../qa/project-scope.js';
import { frameworkOf } from '../framework/framework.controller.js';
import { dependencies } from '../framework/templates.js';
import { CONFIG_FILE, DEVICES, playwrightConfig, type BrowserConfiguration } from './playwright-config.js';

const PATH = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.(ts|json|csv|feature)$|^api\/(pom\.xml|(src\/test|suites)(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(java|xml|properties|ITestNGListener))$/;
const EVIDENCE_MODES = ['off', 'on', 'retain-on-failure'];

export class CreateScript {
  /** Relative path, e.g. tests/login.spec.ts. Files ending in .spec.ts are tests, and so are classes ending in Test.java below api/src/test/java/tests. All others are helpers and data. */
  @IsString() @MaxLength(200) @Matches(PATH, { message: 'Use a relative path such as tests/login.spec.ts, ending in .ts, .json, .csv or .feature. Java files belong below api/src/test, suites below api/suites.' })
  path: string;
  @IsString() @MaxLength(500_000)
  content: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsString({ each: true }) @Matches(/^[a-z0-9][a-z0-9-]{0,39}$/, { each: true, message: 'Tags use lower-case letters, digits and hyphens.' })
  tags?: string[];
  /** The test case this script automates. */
  @IsOptional() @IsUUID()
  testCaseId?: string | null;
  @IsOptional() @IsIn(['manual', 'editor'])
  source?: string;
}
export class UpdateScript {
  /** The version the change is based on. A newer one on the server is a conflict. */
  @IsInt() @Min(1)
  baseVersion: number;
  @IsOptional() @IsString() @MaxLength(500_000)
  content?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsString({ each: true }) @Matches(/^[a-z0-9][a-z0-9-]{0,39}$/, { each: true, message: 'Tags use lower-case letters, digits and hyphens.' })
  tags?: string[];
  @IsOptional() @IsUUID()
  testCaseId?: string | null;
  @IsOptional() @IsIn(['draft', 'approved', 'archived'])
  status?: string;
}
export class ScriptQuery extends PageQuery {
  @IsOptional() @IsIn(['draft', 'approved', 'archived'])
  status?: string;
  @IsOptional() @IsIn(['true', 'false'])
  isTest?: string;
  @IsOptional() @IsString() @MaxLength(40)
  tag?: string;
  /** playwright: tests in a browser. java: API tests with Rest Assured. */
  @IsOptional() @IsIn(['playwright', 'java'])
  engine?: string;
}
export class SaveConfiguration implements BrowserConfiguration {
  @IsString() @MinLength(1) @MaxLength(80)
  name: string;
  @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsIn(['chromium', 'firefox', 'webkit'], { each: true })
  browsers: string[];
  @IsInt() @Min(320) @Max(3840)
  width: number;
  @IsInt() @Min(320) @Max(2160)
  height: number;
  @IsInt() @Min(1000) @Max(600_000)
  timeoutMs: number;
  @IsInt() @Min(0) @Max(5)
  retries: number;
  @IsInt() @Min(1) @Max(8)
  workers: number;
  @IsIn(['off', 'on', 'only-on-failure'])
  screenshot: string;
  @IsIn(EVIDENCE_MODES)
  video: string;
  @IsIn(EVIDENCE_MODES)
  trace: string;
  /** A phone or tablet, which then decides the window size. */
  @IsOptional() @IsIn(DEVICES)
  device?: string | null;
  /** Also runs the tests of one file at the same time, not only different files. */
  @IsOptional() @IsBoolean()
  fullyParallel?: boolean;
}
export class ConfigurationView extends SaveConfiguration { id: string }
export class DecideRecommendation {
  @IsIn(['approved', 'rejected'])
  decision: string;
}
export class ConfigQuery {
  @ValidateIf((o: ConfigQuery) => o.configurationId !== undefined) @IsUUID()
  configurationId?: string;
}
export class ScriptView {
  id: string; path: string; engine: string; isTest: boolean; version: number; status: string; tags: string[]; source: string; testCaseId: string | null; testCaseNumber: number | null;
  testCaseTitle: string | null; updatedBy: string | null; updatedAt: Date; lastStatus: string | null; lastRunAt: Date | null;
}

const SCRIPT = `SELECT f.id, f.path, f.engine, f.is_test AS "isTest", f.version, f.status, f.tags, f.source, f.test_case_id AS "testCaseId", c.number AS "testCaseNumber",
  c.title AS "testCaseTitle", u.display_name AS "updatedBy", f.updated_at AS "updatedAt", last.status AS "lastStatus", last.at AS "lastRunAt"
  FROM automation_files f LEFT JOIN test_cases c ON c.id = f.test_case_id LEFT JOIN users u ON u.id = f.updated_by
  LEFT JOIN LATERAL (SELECT j.created_at AS at, CASE WHEN bool_or(r.status IN ('failed', 'timed_out')) THEN 'failed' WHEN bool_or(r.status = 'passed') THEN 'passed' ELSE min(r.status) END AS status
    FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id WHERE r.file_id = f.id GROUP BY j.id ORDER BY j.created_at DESC LIMIT 1) last ON true`;
const CONFIGURATION = `SELECT id, name, browsers, width, height, timeout_ms AS "timeoutMs", retries, workers, screenshot, video, trace, device, fully_parallel AS "fullyParallel" FROM browser_configurations`;

export const DEFAULT_CONFIGURATION: BrowserConfiguration = {
  name: 'Default', browsers: ['chromium'], width: 1280, height: 720, timeoutMs: 30_000, retries: 0, workers: 1,
  screenshot: 'on', video: 'retain-on-failure', trace: 'retain-on-failure',
};
export async function configurationOf(tx: Tx, projectId: string, id?: string | null): Promise<BrowserConfiguration> {
  if (!id) return DEFAULT_CONFIGURATION;
  const { id: _, ...configuration } = found((await tx.query<ConfigurationView>(`${CONFIGURATION} WHERE project_id = $1 AND id = $2`, [projectId, id])).rows[0], 'Browser configuration');
  return configuration;
}

@ApiTags('Automation scripts') @ApiBearerAuth()
@Controller('projects/:projectId/automation')
export class ScriptsController {
  constructor(private readonly scope: ProjectScope) {}

  @Get('scripts') @RequirePermission('automation.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: ScriptQuery): Promise<Page<ScriptView>> {
    return this.scope.read(req, projectId, (tx) => paginate<ScriptView>(tx,
      `${SCRIPT} WHERE f.project_id = $1 AND CASE WHEN $2::text IS NULL THEN f.status <> 'archived' ELSE f.status = $2 END
         AND ($3::boolean IS NULL OR f.is_test = $3) AND ($4::text IS NULL OR $4 = ANY(f.tags)) AND ($5::text IS NULL OR f.path ILIKE $5) AND ($6::text IS NULL OR f.engine = $6)`,
      [projectId, q.status ?? null, q.isTest ?? null, q.tag ?? null, likePattern(q.search), q.engine ?? null], 'path, id', q));
  }

  @Get('scripts/:id') @RequirePermission('automation.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const script = found((await tx.query<ScriptView & { content: string }>(
        `SELECT s.*, x.content FROM (${SCRIPT} WHERE f.project_id = $1 AND f.id = $2) s JOIN automation_files x ON x.id = s.id`, [projectId, id])).rows[0], 'Script');
      const versions = await tx.query<{ version: number; changedBy: string | null; changedAt: Date }>(
        `SELECT v.version, u.display_name AS "changedBy", v.changed_at AS "changedAt" FROM automation_file_versions v LEFT JOIN users u ON u.id = v.changed_by
         WHERE v.file_id = $1 ORDER BY v.version DESC LIMIT 100`, [id]);
      return { ...script, versions: versions.rows };
    });
  }

  @Get('scripts/:id/versions/:version') @RequirePermission('automation.view')
  version(
    @Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number,
  ): Promise<{ content: string }> {
    return this.scope.read(req, projectId, async (tx) => found((await tx.query<{ content: string }>(
      'SELECT content FROM automation_file_versions WHERE project_id = $1 AND file_id = $2 AND version = $3', [projectId, id, version])).rows[0], 'Version'));
  }

  @Post('scripts') @RequirePermission('automation.manage')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: CreateScript): Promise<{ id: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const id = await createScript(tx, projectId, req.actor.id, body);
      await log('script.created', id, { path: body.path, source: body.source ?? 'manual' });
      return { id };
    });
  }

  /** Changing the content of an approved script returns it to draft. */
  @Patch('scripts/:id') @RequirePermission('automation.manage')
  update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateScript): Promise<{ version: number; status: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const now = found((await tx.query<{ version: number; source: string }>('SELECT version, source FROM automation_files WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Script');
      if (now.source === 'framework' && (body.content !== undefined || body.status)) throw new ConflictException('TestiQ keeps the files of its framework up to date. Put your own code into another folder, for example fixtures, components or keywords.');
      if (now.version !== body.baseVersion) throw new ConflictException(`This script changed since you opened it (now version ${now.version}). Reload it before saving.`);
      await requireIds(tx, 'test_cases', projectId, [body.testCaseId]);
      const { rows } = await tx.query<{ version: number; status: string }>(
        `UPDATE automation_files SET content = coalesce($2, content), tags = coalesce($3, tags), test_case_id = CASE WHEN $4 THEN $5::uuid ELSE test_case_id END, updated_by = $6
         WHERE id = $1 RETURNING version, status`, [id, body.content ?? null, body.tags ?? null, body.testCaseId !== undefined, body.testCaseId ?? null, req.actor.id]);
      let result = rows[0]!;
      // A separate update, so new content can be approved in the same request.
      if (body.status) result = (await tx.query<{ version: number; status: string }>('UPDATE automation_files SET status = $2 WHERE id = $1 RETURNING version, status', [id, body.status])).rows[0]!;
      await markAutomated(tx, body.testCaseId);
      await log(body.status === 'approved' ? 'script.approved' : 'script.updated', id, { version: result.version, status: result.status });
      return result;
    });
  }

  @Get('configurations') @RequirePermission('automation.view')
  configurations(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string): Promise<ConfigurationView[]> {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<ConfigurationView>(`${CONFIGURATION} WHERE project_id = $1 ORDER BY name`, [projectId])).rows);
  }

  @Post('configurations') @RequirePermission('automation.manage')
  addConfiguration(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() c: SaveConfiguration): Promise<{ id: string }> {
    requireFitting(c);
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO browser_configurations (project_id, name, browsers, width, height, timeout_ms, retries, workers, screenshot, video, trace, device, fully_parallel)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [projectId, c.name.trim(), c.browsers, c.width, c.height, c.timeoutMs, c.retries, c.workers, c.screenshot, c.video, c.trace, c.device || null, c.fullyParallel ?? false]);
      await log('browser_configuration.created', rows[0]!.id, { name: c.name });
      return rows[0]!;
    });
  }

  @Put('configurations/:id') @HttpCode(204) @RequirePermission('automation.manage')
  saveConfiguration(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() c: SaveConfiguration): Promise<void> {
    requireFitting(c);
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rowCount } = await tx.query(
        `UPDATE browser_configurations SET name = $3, browsers = $4, width = $5, height = $6, timeout_ms = $7, retries = $8, workers = $9, screenshot = $10, video = $11, trace = $12, device = $13, fully_parallel = $14
         WHERE project_id = $1 AND id = $2`,
        [projectId, id, c.name.trim(), c.browsers, c.width, c.height, c.timeoutMs, c.retries, c.workers, c.screenshot, c.video, c.trace, c.device || null, c.fullyParallel ?? false]);
      found(rowCount || undefined, 'Browser configuration');
      await log('browser_configuration.updated', id, { name: c.name });
    });
  }

  @Delete('configurations/:id') @HttpCode(204) @RequirePermission('automation.manage')
  removeConfiguration(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      found((await tx.query('DELETE FROM browser_configurations WHERE project_id = $1 AND id = $2', [projectId, id])).rowCount || undefined, 'Browser configuration');
      await log('browser_configuration.deleted', id);
    });
  }

  /** Everything a tester's own computer needs: the generated configuration of Playwright, and every file that is not archived. Java files are below api/. */
  @Get('project') @RequirePermission('automation.view')
  export(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: ConfigQuery) {
    return this.scope.read(req, projectId, async (tx) => ({
      dependencies: dependencies(await frameworkOf(tx, projectId)),
      configuration: { path: CONFIG_FILE, content: playwrightConfig(await configurationOf(tx, projectId, q.configurationId)) },
      files: (await tx.query<{ id: string; path: string; version: number; status: string; tags: string[]; content: string }>(
        `SELECT id, path, version, status, tags, content FROM automation_files WHERE project_id = $1 AND status <> 'archived' ORDER BY path`, [projectId])).rows,
    }));
  }

  /** Approving a suggested locator writes a new draft version of the script. Nothing else in the script changes. */
  @Post('recommendations/:id/decision') @HttpCode(200) @RequirePermission('automation.manage')
  decide(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: DecideRecommendation): Promise<{ version: number }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const r = found((await tx.query<{ file_id: string; file_version: number; line: number; old_locator: string; new_locator: string; status: string; result_id: string }>(
        'SELECT * FROM locator_recommendations WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Suggestion');
      if (r.status !== 'proposed') throw new ConflictException('This suggestion is already decided.');
      const file = found((await tx.query<{ content: string; version: number }>('SELECT content, version FROM automation_files WHERE id = $1 FOR UPDATE', [r.file_id])).rows[0], 'Script');
      if (body.decision === 'approved') {
        const lines = file.content.split('\n');
        // Exactly the text and line that failed, so an edited script is never patched by guesswork.
        const at = lines[r.line - 1]?.split(r.old_locator);
        if (at?.length !== 2) throw new ConflictException('The script changed since this run. Run it again to get a new suggestion.');
        lines[r.line - 1] = at.join(r.new_locator);
        file.version = (await tx.query<{ version: number }>('UPDATE automation_files SET content = $2, updated_by = $3 WHERE id = $1 RETURNING version', [r.file_id, lines.join('\n'), req.actor.id])).rows[0]!.version;
      }
      await tx.query('UPDATE locator_recommendations SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1', [id, body.decision, req.actor.id]);
      await log(`locator_recommendation.${body.decision}`, id, { file: r.file_id, version: file.version, from: r.old_locator, to: r.new_locator });
      return { version: file.version };
    });
  }
}

/** Firefox cannot pretend to be a phone. */
function requireFitting(c: SaveConfiguration): void {
  if (c.device && c.browsers.includes('firefox')) throw new BadRequestException('Firefox cannot imitate a phone or tablet. Leave out Firefox or the device.');
}

export async function createScript(tx: Tx, projectId: string, userId: string, s: CreateScript & { source?: string }): Promise<string> {
  if (s.path.toLowerCase() === CONFIG_FILE) throw new BadRequestException(`${CONFIG_FILE} is generated from the browser configuration.`);
  if (/(^|\/)(node_modules|test-results|playwright-report)\/|^api\/target\/|^api\/suites\/testiq-run\.xml$/i.test(s.path)) throw new BadRequestException('This folder is reserved.');
  await requireIds(tx, 'test_cases', projectId, [s.testCaseId]);
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO automation_files (project_id, path, content, tags, source, test_case_id, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [projectId, s.path, s.content, s.tags ?? [], s.source ?? 'manual', s.testCaseId ?? null, userId]);
  await markAutomated(tx, s.testCaseId);
  return rows[0]!.id;
}
export async function markAutomated(tx: Tx, testCaseId?: string | null): Promise<void> {
  if (testCaseId) await tx.query(`UPDATE test_cases SET automation_status = 'automated' WHERE id = $1 AND automation_status <> 'automated'`, [testCaseId]);
}
