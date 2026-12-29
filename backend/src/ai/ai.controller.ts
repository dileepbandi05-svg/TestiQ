import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, ServiceUnavailableException } from '@nestjs/common';
import { javaProblems } from '../api-framework/ai.js';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { plainToInstance, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, validate, ValidateNested } from 'class-validator';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../auth/auth.guard.js';
import { createScript } from '../automation/scripts.controller.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import { Db, type Tx } from '../db/db.service.js';
import { found, paginate, ProjectScope } from '../qa/project-scope.js';
import { CreateTestCase, insertTestCase } from '../qa/test-cases.controller.js';
import { Analyst, conventionErrors } from './analyst.js';
import { AiEngine, type AiModel } from './engine.js';
import { ENTITY_TYPES, Knowledge, type EntityType, type Match } from './knowledge.js';
import { hideSecrets } from './redact.js';
import { rankCases, type RankedCase } from './risk.js';
import { syntaxErrors } from './script-check.js';
import { subjectOf } from './tasks.js';

const TASKS = ['requirement_analysis', 'test_generation', 'failure_analysis', 'defect_triage', 'script_generation', 'assistant', 'command', 'api_scenarios', 'security_finding'];
const TECHNIQUES = ['positive', 'negative', 'boundary', 'validation', 'integration', 'exploratory'];
const STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'];

export class StartAnalysis {
  @IsIn(TASKS)
  task: string;
  /** requirement_analysis, test_generation, api_scenarios */
  @IsOptional() @IsUUID()
  requirementId?: string;
  /** failure_analysis: one failed result of an automated run */
  @IsOptional() @IsUUID()
  resultId?: string;
  /** defect_triage */
  @IsOptional() @IsUUID()
  defectId?: string;
  /** security_finding */
  @IsOptional() @IsUUID()
  vulnerabilityId?: string;
  /** script_generation, instead of or in addition to text */
  @IsOptional() @IsUUID()
  testCaseId?: string;
  /** The request in words: a goal, a question, a command, or wishes for test generation. */
  @IsOptional() @IsString() @MaxLength(4000)
  text?: string;
  /** assistant: the open file */
  @IsOptional() @IsString() @MaxLength(16_000, { message: 'The file is too long for the local model. Select the part you ask about.' })
  code?: string;
  @IsOptional() @IsString() @MaxLength(200)
  path?: string;
  /** test_generation, api_scenarios */
  @IsOptional() @IsInt() @Min(1) @Max(15)
  count?: number;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsIn(TECHNIQUES, { each: true })
  techniques?: string[];
  @IsOptional() @IsIn(['dashboard', 'editor'])
  origin?: string;
}
export class AnalysisQuery extends PageQuery {
  @IsOptional() @IsIn(TASKS)
  task?: string;
  @IsOptional() @IsIn(STATUSES)
  status?: string;
  @IsOptional() @IsUUID()
  requirementId?: string;
  @IsOptional() @IsUUID()
  defectId?: string;
  @IsOptional() @IsUUID()
  jobId?: string;
}
export class SuggestedFile {
  @IsString() @MaxLength(200) @Matches(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.(ts|json|csv|feature|java)$/, { message: 'Use paths such as pages/login.page.ts' })
  path: string;
  @IsString() @Length(1, 500_000)
  code: string;
}
export class ScriptSuggestion {
  @IsString() @MaxLength(200) @Matches(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.spec\.ts$|^api\/src\/test\/java\/tests\/[A-Za-z0-9_]+Test\.java$/, { message: 'Use a path such as tests/login.spec.ts' })
  path: string;
  @IsString() @Length(1, 500_000)
  code: string;
  /** What the test needs besides: page objects, locators, data. Only in projects with a framework. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => SuggestedFile)
  files?: SuggestedFile[];
}
export class EditSuggestion {
  /** A test case (title, preconditions, testData, priority, steps) or a script (path, code, files). */
  @IsObject()
  content: Record<string, unknown>;
}
export class DecideSuggestion {
  @IsIn(['accepted', 'rejected'])
  decision: 'accepted' | 'rejected';
}
export class SearchQuery {
  @IsString() @Length(2, 500)
  q: string;
  /** Comma-separated: requirement, test_case, defect, script, page. */
  @IsOptional() @Matches(new RegExp(`^(${ENTITY_TYPES.join('|')})(,(${ENTITY_TYPES.join('|')}))*$`))
  types?: string;
}
export class SimilarDefects {
  @IsString() @Length(3, 5000)
  text: string;
  @IsOptional() @IsUUID()
  exceptId?: string;
}
export class RiskQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500)
  limit: number = 50;
}
export class SaveAiSettings {
  /** A chat model that is installed. */
  @IsString() @MaxLength(80)
  model: string;
}
export class AnalysisView {
  id: string; number: number; task: string; title: string; status: string; origin: string; progress: string; error: string; model: string; createdBy: string | null; createdById: string;
  createdAt: Date; startedAt: Date | null; finishedAt: Date | null; cancelRequested: boolean; open: number; accepted: number; rejected: number;
}

const SELECT = `SELECT a.id, a.number, a.task, a.title, a.status, a.origin, a.progress, a.error, a.model, u.display_name AS "createdBy", a.created_by AS "createdById", a.created_at AS "createdAt",
  a.started_at AS "startedAt", a.finished_at AS "finishedAt", a.cancel_requested_at IS NOT NULL AS "cancelRequested", s.open, s.accepted, s.rejected
  FROM ai_analysis a LEFT JOIN users u ON u.id = a.created_by
  LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE status = 'proposed')::int AS open, count(*) FILTER (WHERE status = 'accepted')::int AS accepted, count(*) FILTER (WHERE status = 'rejected')::int AS rejected
    FROM ai_recommendations WHERE analysis_id = a.id) s ON true`;

@ApiTags('AI settings') @ApiBearerAuth()
@Controller('ai')
export class AiSettingsController {
  constructor(private readonly db: Db, private readonly engine: AiEngine, private readonly audit: AuditService) {}

  /** Whether the local AI can be used now, and with which models. */
  @Get('status') @RequirePermission('ai.use')
  async status(@Req() req: AppRequest): Promise<{ available: boolean; reason: string; model: string | null; models: AiModel[] }> {
    let models: AiModel[];
    try { models = await this.engine.models(); } catch (e) {
      if (!(e instanceof ServiceUnavailableException)) throw e;
      return { available: false, reason: e.message, model: null, models: [] };
    }
    const model = await this.db.as(req.actor.id, (tx) => chosenModel(tx, models));
    const search = models.some((m) => m.kind === 'embedding' && m.installed);
    return { available: !!model && search, reason: model && search ? '' : 'The models are not installed yet. The first start downloads them.', model, models };
  }

  @Put('settings') @HttpCode(204) @RequirePermission('settings.manage')
  async save(@Req() req: AppRequest, @Body() body: SaveAiSettings): Promise<void> {
    if (!(await this.engine.models()).some((m) => m.id === body.model && m.kind === 'chat' && m.installed)) throw new BadRequestException('This model is not installed.');
    await this.db.as(req.actor.id, async (tx) => {
      await tx.query(`INSERT INTO system_settings (key, value, updated_by) VALUES ('ai', $1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by`, [JSON.stringify({ model: body.model }), req.actor.id]);
      await this.audit.record(tx, req, { action: 'ai_settings.updated', entityType: 'system_setting', entityId: 'ai', details: { model: body.model } });
    });
  }
}

/** The Admin's choice, or the largest installed model. */
async function chosenModel(tx: Tx, models: AiModel[]): Promise<string | null> {
  const wanted = (await tx.query<{ model: string }>(`SELECT value->>'model' AS model FROM system_settings WHERE key = 'ai'`)).rows[0]?.model;
  const installed = models.filter((m) => m.kind === 'chat' && m.installed).sort((a, b) => b.memoryGb - a.memoryGb);
  return (installed.find((m) => m.id === wanted) ?? installed[0])?.id ?? null;
}

@ApiTags('AI') @ApiBearerAuth()
@Controller('projects/:projectId/ai')
export class AiController {
  constructor(private readonly scope: ProjectScope, private readonly engine: AiEngine, private readonly analyst: Analyst, private readonly knowledge: Knowledge) {}

  @Get('analyses') @RequirePermission('ai.use')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: AnalysisQuery): Promise<Page<AnalysisView>> {
    return this.scope.read(req, projectId, (tx) => paginate<AnalysisView>(tx,
      `${SELECT} WHERE a.project_id = $1 AND ($2::text IS NULL OR a.task = $2) AND ($3::text IS NULL OR a.status = $3) AND ($4::text IS NULL OR a.title ILIKE $4)
         AND ($5::uuid IS NULL OR a.requirement_id = $5) AND ($6::uuid IS NULL OR a.defect_id = $6) AND ($7::uuid IS NULL OR a.job_id = $7)`,
      [projectId, q.task ?? null, q.status ?? null, likePattern(q.search), q.requirementId ?? null, q.defectId ?? null, q.jobId ?? null], 'number DESC', q));
  }

  @Post('analyses') @RequirePermission('ai.use')
  async start(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: StartAnalysis): Promise<{ id: string; number: number }> {
    const models = await this.engine.models();
    const created = await this.scope.write(req, projectId, async (tx, log) => {
      const model = await chosenModel(tx, models);
      if (!model) throw new ServiceUnavailableException('No language model is installed yet. The first start downloads it.');
      const waiting = (await tx.query('SELECT 1 FROM ai_analysis WHERE created_by = $1 AND finished_at IS NULL', [req.actor.id])).rowCount!;
      if (waiting >= 10) throw new ConflictException('Ten of your requests are already waiting. Wait for one to finish, or cancel one.');
      const { origin = 'dashboard', ...request } = hideSecrets(body);
      const subject = await subjectOf(tx, projectId, request);
      const { rows } = await tx.query<{ id: string; number: number }>(
        `INSERT INTO ai_analysis (project_id, task, title, origin, request, model, requirement_id, test_case_id, defect_id, job_id, result_id, created_by, vulnerability_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id, number`,
        [projectId, body.task, subject.title, origin, JSON.stringify(request), model, subject.requirement_id ?? null, subject.test_case_id ?? null, subject.defect_id ?? null, subject.job_id ?? null, subject.result_id ?? null, req.actor.id, subject.vulnerability_id ?? null]);
      await log('ai_analysis.requested', rows[0]!.id, { task: body.task, model, title: subject.title });
      return rows[0]!;
    });
    this.analyst.wake();
    return created;
  }

  @Get('analyses/:id') @RequirePermission('ai.use')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const analysis = found((await tx.query<AnalysisView & {
        request: StartAnalysis; output: Record<string, unknown> | null; promptVersion: string; requirementId: string | null; testCaseId: string | null; defectId: string | null; vulnerabilityId: string | null; jobId: string | null; resultId: string | null;
      }>(`SELECT v.*, x.request, x.output, x.prompt_version AS "promptVersion", x.requirement_id AS "requirementId", x.test_case_id AS "testCaseId", x.defect_id AS "defectId", x.vulnerability_id AS "vulnerabilityId", x.job_id AS "jobId", x.result_id AS "resultId"
          FROM (${SELECT} WHERE a.project_id = $1 AND a.id = $2) v JOIN ai_analysis x ON x.id = v.id`, [projectId, id])).rows[0], 'Analysis');
      const suggestions = await tx.query<{
        id: string; kind: string; content: Record<string, unknown>; edited: boolean; status: string; decidedBy: string | null; decidedAt: Date | null; testCaseId: string | null; testCaseNumber: number | null; fileId: string | null;
      }>(`SELECT r.id, r.kind, r.content, r.content <> r.original AS edited, r.status, u.display_name AS "decidedBy", r.decided_at AS "decidedAt", r.test_case_id AS "testCaseId", c.number AS "testCaseNumber", r.file_id AS "fileId"
          FROM ai_recommendations r LEFT JOIN users u ON u.id = r.decided_by LEFT JOIN test_cases c ON c.id = r.test_case_id WHERE r.analysis_id = $1 ORDER BY r.position`, [id]);
      return { ...analysis, suggestions: suggestions.rows };
    });
  }

  /** The record of every model call of an analysis: what the model was given, and what it answered. */
  @Get('analyses/:id/calls') @RequirePermission('ai.use')
  calls(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<{
      step: string; model: string; prompt: string; response: string; promptSha256: string; promptTokens: number; responseTokens: number; durationMs: number; outcome: string; at: Date;
    }>(`SELECT step, model, prompt, response, prompt_sha256 AS "promptSha256", prompt_tokens AS "promptTokens", response_tokens AS "responseTokens", duration_ms AS "durationMs", outcome, at
        FROM ai_execution_logs WHERE project_id = $1 AND analysis_id = $2 ORDER BY ai_execution_logs.id`, [projectId, id])).rows);
  }

  @Post('analyses/:id/cancel') @HttpCode(204) @RequirePermission('ai.use')
  cancel(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rowCount } = await tx.query(
        `UPDATE ai_analysis SET cancel_requested_at = now(), status = CASE status WHEN 'queued' THEN 'cancelled' ELSE status END, finished_at = CASE status WHEN 'queued' THEN now() END
         WHERE project_id = $1 AND id = $2 AND finished_at IS NULL`, [projectId, id]);
      if (!rowCount) throw new ConflictException('This request is already finished.');
      await log('ai_analysis.cancelled', id);
    });
  }

  /** Changes a suggestion before it is accepted. What the AI wrote stays on record. */
  @Patch('suggestions/:id') @HttpCode(204) @RequirePermission('ai.use')
  edit(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: EditSuggestion): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const s = await this.suggestion(tx, projectId, id);
      await checked(s.kind, body.content);
      await tx.query('UPDATE ai_recommendations SET content = $2 WHERE id = $1', [id, JSON.stringify({ ...s.content, ...body.content })]);
      await log('ai_suggestion.edited', id);
    });
  }

  /** Accepting creates a draft test case or a draft script. Approving that draft is a separate step, as for any other. */
  @Post('suggestions/:id/decision') @HttpCode(200) @RequirePermission('ai.use')
  decide(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: DecideSuggestion): Promise<{ testCaseId?: string; fileId?: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const s = await this.suggestion(tx, projectId, id);
      const created: { testCaseId?: string; fileId?: string } = {};
      if (body.decision === 'accepted') {
        const content = await checked(s.kind, s.content);
        if (content instanceof ScriptSuggestion) {
          const java = content.path.endsWith('.java');
          const errors = java ? [] : syntaxErrors(content.code);
          if (errors.length) throw new BadRequestException(['The script is not valid TypeScript. Edit it first.', ...errors]);
          const files = content.files ?? [];
          const broken = await (java ? javaProblems : conventionErrors)(tx, projectId, [{ path: content.path, content: content.code }, ...files.map((f) => ({ path: f.path, content: f.code }))]);
          if (broken.length) throw new BadRequestException(['The script does not follow the framework of this project. Edit it first.', ...broken.slice(0, 20)]);
          for (const f of files) await createScript(tx, projectId, req.actor.id, { path: f.path, content: f.code, source: 'ai' });
          created.fileId = await createScript(tx, projectId, req.actor.id, { path: content.path, content: content.code, source: 'ai', testCaseId: s.test_case_id });
        } else {
          created.testCaseId = (await insertTestCase(tx, projectId, req.actor.id, { ...content, tags: [String(s.content['technique'] ?? 'ai')], requirementIds: s.requirement_id ? [s.requirement_id] : [] }, 'ai')).id;
        }
      }
      await tx.query('UPDATE ai_recommendations SET status = $2, decided_by = $3, decided_at = now(), test_case_id = $4, file_id = $5 WHERE id = $1', [id, body.decision, req.actor.id, created.testCaseId ?? null, created.fileId ?? null]);
      await log(`ai_suggestion.${body.decision}`, id, { analysis: s.analysis_id, ...created });
      return created;
    });
  }

  @Get('search') @RequirePermission('ai.use')
  search(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: SearchQuery): Promise<Match[]> {
    return this.find(req, projectId, q.q, (q.types?.split(',') as EntityType[] | undefined) ?? ENTITY_TYPES, 20, {});
  }

  /** Existing defects that may describe the same problem, for a report that is being written or already saved. */
  @Post('similar-defects') @HttpCode(200) @RequirePermission('ai.use')
  async similarDefects(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: SimilarDefects): Promise<Match[]> {
    return (await this.find(req, projectId, body.text, ['defect'], 5, { asDocument: true, except: body.exceptId })).filter((m) => m.similarity >= 0.7);
  }

  /** Approved test cases, those most worth running first, each with its reasons. */
  @Get('risk-selection') @RequirePermission('ai.use')
  risk(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: RiskQuery): Promise<RankedCase[]> {
    return this.scope.read(req, projectId, async (tx) => (await rankCases(tx, projectId)).slice(0, q.limit));
  }

  private async find(req: AppRequest, projectId: string, text: string, types: readonly EntityType[], limit: number, options: { asDocument?: boolean; except?: string }): Promise<Match[]> {
    await this.scope.read(req, projectId, async () => undefined); // 404 for a project the person cannot open
    return (await this.knowledge.search(req.actor.id, projectId, text, types, limit, options)).map((m) => ({ ...m, content: m.content.slice(0, 400) }));
  }

  private async suggestion(tx: Tx, projectId: string, id: string) {
    const s = found((await tx.query<{ analysis_id: string; kind: string; status: string; content: Record<string, unknown>; requirement_id: string | null; test_case_id: string | null }>(
      `SELECT r.analysis_id, r.kind, r.status, r.content, a.requirement_id, a.test_case_id FROM ai_recommendations r JOIN ai_analysis a ON a.id = r.analysis_id WHERE r.project_id = $1 AND r.id = $2 FOR UPDATE OF r`, [projectId, id])).rows[0], 'Suggestion');
    if (s.status !== 'proposed') throw new ConflictException('This suggestion is already decided.');
    return s;
  }
}

/** Suggestions follow the same rules as records people write. */
async function checked(kind: string, content: Record<string, unknown>): Promise<CreateTestCase | ScriptSuggestion> {
  const { technique: _t, criteria: _c, ...fields } = content;
  const value = kind === 'script' ? plainToInstance(ScriptSuggestion, fields) : plainToInstance(CreateTestCase, fields);
  const errors = await validate(value, { whitelist: true, forbidNonWhitelisted: true });
  if (errors.length) throw new BadRequestException(errors.flatMap((e) => Object.values(e.constraints ?? { nested: `${e.property} is not valid` })));
  return value;
}
