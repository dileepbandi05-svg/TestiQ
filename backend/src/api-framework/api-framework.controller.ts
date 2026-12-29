import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { JobStarter } from '../automation/job-starter.js';
import { contentHash, LocalFile, type RunFile } from '../automation/jobs.controller.js';
import { createScript } from '../automation/scripts.controller.js';
import type { AppRequest } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { found, ProjectScope } from '../qa/project-scope.js';
import { isManaged, readProject, SUITES, type SourceFile } from './checks.js';
import { adviceOf, coverageOf, endpointsOf, failingTests } from './coverage.js';
import { generate } from './generate.js';
import { readOpenApi, type Definition, type Endpoint } from './openapi.js';
import { apiFrameworkOf, planJavaRun, type JavaSettings } from './run.js';
import { recommend, valueOf } from './scenarios.js';
import { templateFiles, type ApiFramework } from './templates.js';

export class SaveApiFramework implements ApiFramework {
  /** Also tests written as feature files. TestNG stays the runner. */
  @IsBoolean()
  cucumber: boolean;
  /** Test classes that run at the same time. */
  @IsInt() @Min(1) @Max(8)
  threads: number;
}
export class ImportOpenApi {
  /** An OpenAPI 3 or Swagger 2 document as JSON or YAML. TestiQ does not fetch addresses. */
  @IsString() @MaxLength(3_000_000, { message: 'The document is larger than 3 MB.' })
  document: string;
  /** What all paths begin with, if it is not what the document says. Empty for nothing. */
  @IsOptional() @IsString() @MaxLength(200) @Matches(/^(?:\/[\w.~-]+)*$/, { message: 'Write a path such as /api/v1.' })
  prefix?: string;
}
export class GenerateTests {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ArrayUnique() @IsUUID(undefined, { each: true })
  endpointIds: string[];
}
export class ChosenTest {
  /** The full name of the class, such as tests.MembersTest */
  @IsString() @MaxLength(200) @Matches(/^tests\.[\w.]+$/, { message: 'Name a class of the package tests.' })
  class: string;
  /** As in the results. Without the part after ›, all rows of data. */
  @IsString() @MaxLength(1000)
  title: string;
}
export class StartJavaRun {
  @IsUUID()
  environmentId: string;
  /** Required for production environments, which only an Admin Tester can use. */
  @IsOptional() @IsBoolean()
  confirmProduction?: boolean;
  /** Only for production: also sends POST, PUT, PATCH and DELETE. Without it, such requests are refused and their tests fail. */
  @IsOptional() @IsBoolean()
  allowChanges?: boolean;
  /** The approved tests of a suite. Without any choice, all approved tests. */
  @IsOptional() @IsIn(SUITES)
  suite?: string;
  /** A suite of the project below api/suites. */
  @IsOptional() @IsUUID()
  suiteFileId?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique() @IsUUID(undefined, { each: true })
  scriptIds?: string[];
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ChosenTest)
  tests?: ChosenTest[];
  @IsOptional() @IsIn(['worker', 'local'])
  runner?: 'worker' | 'local';
  @IsOptional() @IsIn(['dashboard', 'editor'])
  origin?: string;
  /** Only for local runs: the files as they are on that computer. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => LocalFile)
  localFiles?: LocalFile[];
}
interface StoredFile extends SourceFile { id: string; status: string; source: string; tags: string[] }

const FEATURES_TEST = 'api/src/test/java/tests/FeaturesTest.java';
export async function javaFiles(tx: Tx, projectId: string): Promise<StoredFile[]> {
  return (await tx.query<StoredFile>(`SELECT id, path, content, status, source, tags FROM automation_files WHERE project_id = $1 AND engine = 'java' AND status <> 'archived' ORDER BY path`, [projectId])).rows;
}
export async function storedEndpoints(tx: Tx, projectId: string): Promise<(Endpoint & { id: string })[]> {
  return (await tx.query<Endpoint & { id: string }>('SELECT id, method, path, name, area, secured, statuses, definition FROM api_endpoints WHERE project_id = $1 ORDER BY area, path, method', [projectId])).rows;
}

/** API tests in Java with Rest Assured. */
@ApiTags('API automation framework') @ApiBearerAuth()
@Controller('projects/:projectId/api-automation')
export class ApiFrameworkController {
  constructor(private readonly scope: ProjectScope, private readonly jobs: JobStarter) {}

  @Get() @RequirePermission('automation.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const framework = await apiFrameworkOf(tx, projectId) ?? null;
      const files = await javaFiles(tx, projectId);
      const { inventory, problems } = readProject(files);
      const id = new Map(files.map((f) => [f.path, f]));
      const endpoints = await endpointsOf(tx, projectId, inventory);
      const failing = await failingTests(tx, projectId);
      const approved = inventory.tests.filter((t) => id.get(t.path)?.status === 'approved');
      return {
        framework, outdated: !!framework && [...templateFiles(framework)].some(([path, content]) => isManaged(path) && id.get(path)?.content !== content),
        coverage: coverageOf(endpoints), endpoints, failing, advice: adviceOf(endpoints, failing),
        suites: [...SUITES.map((name) => ({ name, fileId: null as string | null, tests: approved.filter((t) => t.groups.includes(name)).length })),
          ...files.filter((f) => /^api\/suites\/.+\.xml$/.test(f.path) && !isManaged(f.path)).map((f) => ({ name: f.path.slice('api/suites/'.length, -4), fileId: f.id as string | null, tests: null as number | null }))],
        tests: inventory.tests.map((t) => ({ ...t, fileId: id.get(t.path)!.id, status: id.get(t.path)!.status })),
        parts: { services: inventory.services.map((s) => ({ ...s, fileId: id.get(s.path)!.id })), models: inventory.models.map((m) => ({ ...m, fileId: id.get(m.path)!.id })), keywords: inventory.keywords, data: inventory.data.map((d) => ({ ...d, fileId: id.get(d.path)!.id })) },
        problems: problems.slice(0, 500).map((p) => ({ ...p, fileId: id.get(p.path)!.id })),
      };
    });
  }

  /** Sets the framework up, or updates the files that TestiQ keeps. Files of the project are never changed or removed. */
  @Put() @HttpCode(200) @RequirePermission('automation.manage')
  save(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: SaveApiFramework): Promise<{ added: string[]; updated: string[] }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const first = !(await apiFrameworkOf(tx, projectId));
      await tx.query(`INSERT INTO api_frameworks (project_id, cucumber, threads, updated_by) VALUES ($1, $2, $3, $4)
        ON CONFLICT (project_id) DO UPDATE SET cucumber = excluded.cucumber, threads = excluded.threads, updated_by = excluded.updated_by`, [projectId, body.cucumber, body.threads, req.actor.id]);
      const { rows } = await tx.query<StoredFile>('SELECT id, path, content, status, source FROM automation_files WHERE project_id = $1 FOR UPDATE', [projectId]);
      const present = new Map(rows.map((f) => [f.path.toLowerCase(), f]));
      const added: string[] = [], updated: string[] = [];
      const wanted = templateFiles(body);
      for (const [path, content] of wanted) {
        const now = present.get(path.toLowerCase());
        if (!now) {
          // The examples come once. Someone who removed them does not want them back.
          if (!isManaged(path) && !first && !/feature|Features/.test(path)) continue;
          const id = await createScript(tx, projectId, req.actor.id, { path, content, source: isManaged(path) ? 'framework' : 'manual' });
          // Tests are approved by a person, like all others.
          if (!path.startsWith('api/src/test/java/tests/')) await tx.query(`UPDATE automation_files SET status = 'approved' WHERE id = $1`, [id]);
          added.push(path);
        } else if (isManaged(path)) {
          if (now.source !== 'framework') throw new ConflictException(`The project already has its own file ${now.path}. Rename or archive it first.`);
          if (now.content === content && now.status === 'approved') continue;
          await tx.query('UPDATE automation_files SET content = $2, updated_by = $3 WHERE id = $1', [now.id, content, req.actor.id]);
          await tx.query(`UPDATE automation_files SET status = 'approved' WHERE id = $1`, [now.id]);
          updated.push(path);
        } else if (now.status === 'archived' && path === FEATURES_TEST) {
          // It was archived together with Cucumber, not by a person.
          await tx.query(`UPDATE automation_files SET status = 'draft' WHERE id = $1`, [now.id]);
          updated.push(path);
        }
      }
      // Without Cucumber its classes would no longer compile.
      if (!body.cucumber) {
        const left = rows.filter((f) => f.status !== 'archived' && (f.source === 'framework' && isManaged(f.path) && !wanted.has(f.path) || f.path.endsWith('.java') && f.path.startsWith('api/') && /\bio\.cucumber\b|\bFeatureTests\b/.test(f.content)));
        const own = left.filter((f) => f.source !== 'framework' && f.path !== FEATURES_TEST);
        if (own.length) throw new ConflictException(`These files need Cucumber: ${own.map((f) => f.path).join(', ')}. Archive them first.`);
        for (const f of left) { await tx.query(`UPDATE automation_files SET status = 'archived' WHERE id = $1`, [f.id]); updated.push(f.path); }
      }
      await log('api_framework.saved', projectId, { ...body, added: added.length, updated: updated.length });
      return { added, updated };
    });
  }

  /** Replaces the endpoint inventory with a new document. What the runs saw is kept. */
  @Post('openapi') @HttpCode(200) @RequirePermission('automation.manage')
  importDocument(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: ImportOpenApi) {
    const document = readOpenApi(body.document, body.prefix);
    return this.scope.write(req, projectId, async (tx, log) => {
      const before = new Map((await storedEndpoints(tx, projectId)).map((e) => [`${e.method} ${e.path}`, e]));
      const now = new Set(document.endpoints.map((e) => `${e.method} ${e.path}`));
      const added = [...now].filter((k) => !before.has(k)), removed = [...before.keys()].filter((k) => !now.has(k));
      const { rows } = await tx.query<{ key: string }>(
        `WITH d AS (SELECT DISTINCT ON (method, path) * FROM jsonb_to_recordset($2::jsonb) AS x(method text, path text, name text, area text, secured boolean, statuses int[], definition jsonb) ORDER BY method, path),
           old AS (SELECT method, path, definition, secured FROM api_endpoints WHERE project_id = $1),
           saved AS (INSERT INTO api_endpoints AS e (project_id, method, path, name, area, secured, statuses, definition) SELECT $1, method, path, name, area, secured, statuses, definition FROM d
             ON CONFLICT (project_id, method, path) DO UPDATE SET name = excluded.name, area = excluded.area, secured = excluded.secured, statuses = excluded.statuses, definition = excluded.definition,
               changed_at = CASE WHEN e.definition <> excluded.definition OR e.secured <> excluded.secured THEN now() ELSE e.changed_at END)
         SELECT d.method || ' ' || d.path AS key FROM d JOIN old USING (method, path) WHERE old.definition <> d.definition OR old.secured <> d.secured ORDER BY 1`, [projectId, JSON.stringify(document.endpoints)]);
      await tx.query('DELETE FROM api_endpoints WHERE project_id = $1 AND NOT (method || \' \' || path) = ANY($2::text[])', [projectId, [...now]]);
      const changed = rows.map((r) => r.key);
      await log('openapi.imported', projectId, { title: document.title, version: document.version, endpoints: now.size, added: added.length, changed: changed.length, removed: removed.length });
      return { title: document.title, version: document.version, prefix: document.prefix, endpoints: now.size, added, changed, removed };
    });
  }

  /** One endpoint with a valid payload and the positive and negative scenarios that follow from its document. */
  @Get('endpoints/:id') @RequirePermission('automation.view')
  endpoint(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const all = await storedEndpoints(tx, projectId);
      const e = found(all.find((x) => x.id === id), 'Endpoint');
      const definition: Definition = e.definition;
      const { rows: calls } = await tx.query<{ jobId: string; jobNumber: number; resultId: string; title: string; status: number; durationMs: number; at: Date }>(
        `SELECT c.job_id AS "jobId", j.number AS "jobNumber", c.result_id AS "resultId", r.title, c.status, c.duration_ms AS "durationMs", j.created_at AS at FROM api_calls c JOIN automation_jobs j ON j.id = c.job_id JOIN automation_results r ON r.id = c.result_id
         WHERE c.project_id = $1 AND c.method = $2 AND c.path = $3 ORDER BY c.id DESC LIMIT 50`, [projectId, e.method, e.path]);
      return { ...e, definition, payload: definition.body ? valueOf(definition.body.schema) : null, ...recommend(e, all), recentCalls: calls };
    });
  }

  /** Writes endpoint, service, model, payload, data and test files as drafts. Files that exist already stay as they are. */
  @Post('generate') @HttpCode(200) @RequirePermission('automation.manage')
  generate(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: GenerateTests): Promise<{ created: { id: string; path: string }[]; kept: string[]; notes: string[] }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      if (!(await apiFrameworkOf(tx, projectId))) throw new ConflictException('Set up the API framework of this project first.');
      const all = await storedEndpoints(tx, projectId);
      const chosen = all.filter((e) => body.endpointIds.includes(e.id));
      if (chosen.length !== body.endpointIds.length) throw new BadRequestException('Some of these endpoints do not exist any more.');
      // One class holds all endpoints of an area, so the others of the area belong to it as well.
      const { files, notes } = generate(all.filter((e) => chosen.some((c) => c.area === e.area)), all);
      const present = new Set((await tx.query<{ path: string }>('SELECT lower(path) AS path FROM automation_files WHERE project_id = $1', [projectId])).rows.map((r) => r.path));
      const created: { id: string; path: string }[] = [], kept: string[] = [];
      for (const f of files) {
        if (present.has(f.path.toLowerCase())) { kept.push(f.path); continue; }
        if (f.path.length > 200) { notes.push(`${f.path} has a name that is too long and was left out.`); continue; }
        present.add(f.path.toLowerCase());
        created.push({ id: await createScript(tx, projectId, req.actor.id, { path: f.path, content: f.content, source: 'generator' }), path: f.path });
      }
      await log('api_tests.generated', projectId, { endpoints: chosen.map((e) => `${e.method} ${e.path}`).slice(0, 50), files: created.length });
      return { created, kept, notes: [...new Set(notes)] };
    });
  }

  @Post('runs') @RequirePermission('automation.run')
  async run(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: StartJavaRun): Promise<{ id: string; token?: string; readOnly: boolean }> {
    if ([body.suite, body.suiteFileId, body.scriptIds, body.tests].filter(Boolean).length > 1 && !(body.suite && body.scriptIds)) throw new BadRequestException('Choose either a suite, classes or single tests.');
    if (body.localFiles && body.runner !== 'local') throw new BadRequestException('localFiles is only for local runs.');
    let readOnly = false;
    const job = await this.jobs.start(req, projectId, 'java.run', body, { kind: body.suite ?? 'functional', runner: body.runner, origin: body.origin }, async (tx, environment) => {
      readOnly = environment.kind === 'production' && !body.allowChanges;
      return body.localFiles ? localJavaRun(tx, projectId, body, readOnly) : planJavaRun(tx, projectId, { suite: body.suite, suiteFileId: body.suiteFileId, scriptIds: body.scriptIds, only: body.tests }, readOnly);
    });
    return { ...job, readOnly };
  }
}

/** Compares what runs on the tester's computer with the stored versions, so that the run says what it really tested. */
async function localJavaRun(tx: Tx, projectId: string, body: StartJavaRun, readOnly: boolean): Promise<{ title: string; settings: JavaSettings }> {
  const stored = new Map((await javaFiles(tx, projectId)).map((f) => [f.path, f]));
  const versions = new Map((await tx.query<{ id: string; version: number }>(`SELECT id, version FROM automation_files WHERE project_id = $1 AND engine = 'java'`, [projectId])).rows.map((r) => [r.id, r.version]));
  const files = body.localFiles!.map(({ path, sha256, run }): RunFile => {
    const known = stored.get(path);
    return { id: known?.id ?? null, path, version: known ? versions.get(known.id)! : 0, run, ...(!(known && contentHash(known.content) === sha256) && { localChanges: true as const }) };
  });
  const run = files.filter((f) => f.run);
  if (!run.length) throw new BadRequestException('Choose at least one test.');
  const threads = (await apiFrameworkOf(tx, projectId))?.threads ?? 1;
  const title = body.tests?.length === 1 ? body.tests[0]!.title : body.suite ? `API suite ${body.suite}` : run.length === 1 ? run[0]!.path.split('/').at(-1)!.replace('.java', '') : `${run.length} API test classes`;
  return { title: title.slice(0, 300), settings: { files, suite: body.suite ?? null, suiteFile: null, ...(body.tests && { only: body.tests }), threads, readOnly } };
}
