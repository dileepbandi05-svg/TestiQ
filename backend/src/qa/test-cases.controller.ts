import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength, ValidateNested } from 'class-validator';
import type { Response } from 'express';
import { RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { found, LEVELS, paginate, ProjectScope, requireIds } from './project-scope.js';
import { MIME, readTable, toCsv, toXlsx, type Cell } from './tabular.js';

const AUTOMATION = ['manual', 'planned', 'automated'];
const STATUSES = ['draft', 'approved', 'archived'];

export class StepInput {
  @IsString() @Length(1, 4000) @Matches(/\S/, { message: 'action must not be blank' })
  action: string;
  @IsOptional() @IsString() @MaxLength(4000)
  expectedResult?: string;
}
export class CreateTestCase {
  @IsString() @Length(1, 300) @Matches(/\S/, { message: 'title must not be blank' })
  title: string;
  @IsOptional() @IsUUID()
  suiteId?: string | null;
  @IsOptional() @IsString() @MaxLength(20000)
  preconditions?: string;
  @IsOptional() @IsString() @MaxLength(20000)
  testData?: string;
  @IsOptional() @IsIn(LEVELS)
  priority?: string;
  @IsOptional() @IsIn(LEVELS)
  severity?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @Length(1, 40, { each: true })
  tags?: string[];
  @IsOptional() @IsIn(AUTOMATION)
  automationStatus?: string;
  /** Replaces all steps. */
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => StepInput)
  steps?: StepInput[];
  /** Replaces all requirement links. */
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ArrayUnique() @IsUUID(undefined, { each: true })
  requirementIds?: string[];
}
export class UpdateTestCase extends PartialType(CreateTestCase) {
  /** Only approved cases can be planned and executed. */
  @IsOptional() @IsIn(STATUSES)
  status?: string;
}
export class TestCaseQuery extends PageQuery {
  @IsOptional() @IsIn(STATUSES)
  status?: string;
  @IsOptional() @IsUUID()
  suiteId?: string;
  @IsOptional() @IsString() @MaxLength(40)
  tag?: string;
}
export class ExportQuery extends TestCaseQuery {
  @IsIn(['csv', 'xlsx'])
  format: 'csv' | 'xlsx';
}
export class SuiteInput {
  @IsString() @Length(1, 120) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;
  @IsOptional() @IsString() @MaxLength(4000)
  description?: string;
}
export class TestCaseView {
  id: string; number: number; title: string; suiteId: string | null; suiteName: string | null; preconditions: string; testData: string;
  priority: string; severity: string; tags: string[]; automationStatus: string; status: string; source: string; lastResult: string; updatedAt: Date;
}

const SELECT = `SELECT c.id, c.number, c.title, c.suite_id AS "suiteId", s.name AS "suiteName", c.preconditions, c.test_data AS "testData", c.priority, c.severity,
  c.tags, c.automation_status AS "automationStatus", c.status, c.source, c.updated_at AS "updatedAt",
  coalesce((SELECT e.status FROM test_executions e WHERE e.test_case_id = c.id AND e.finished_at IS NOT NULL ORDER BY e.finished_at DESC LIMIT 1), 'not_run') AS "lastResult"
  FROM test_cases c LEFT JOIN test_suites s ON s.id = c.suite_id`;
const COLUMNS = ['Key', 'Title', 'Suite', 'Preconditions', 'Test Data', 'Priority', 'Severity', 'Tags', 'Automation', 'Step', 'Expected Result'];

@ApiTags('Test cases') @ApiBearerAuth()
@Controller('projects/:projectId')
export class TestCasesController {
  constructor(private readonly scope: ProjectScope) {}

  @Get('test-suites')
  suites(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<{ id: string; name: string; description: string; testCaseCount: number }>(
      `SELECT s.id, s.name, s.description, (SELECT count(*)::int FROM test_cases c WHERE c.suite_id = s.id) AS "testCaseCount"
       FROM test_suites s WHERE s.project_id = $1 ORDER BY lower(s.name)`, [projectId])).rows);
  }

  @Post('test-suites') @RequirePermission('testcase.manage')
  createSuite(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: SuiteInput): Promise<{ id: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ id: string }>('INSERT INTO test_suites (project_id, name, description) VALUES ($1, $2, $3) RETURNING id',
        [projectId, body.name.trim(), body.description ?? '']);
      await log('test_suite.created', rows[0]!.id, { name: body.name });
      return rows[0]!;
    });
  }

  /** Test cases of a deleted suite are kept without a suite. */
  @Delete('test-suites/:id') @HttpCode(204) @RequirePermission('testcase.manage')
  deleteSuite(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ name: string }>('DELETE FROM test_suites WHERE project_id = $1 AND id = $2 RETURNING name', [projectId, id]);
      await log('test_suite.deleted', id, { name: found(rows[0], 'Test suite').name });
    });
  }

  @Get('test-cases')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: TestCaseQuery): Promise<Page<TestCaseView>> {
    return this.scope.read(req, projectId, (tx) => paginate<TestCaseView>(tx, `${SELECT} WHERE ${FILTER}`, filterArgs(projectId, q), 'number DESC', q));
  }

  /** One row per step, in the same layout that import reads. */
  @Get('test-cases/export')
  async export(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: ExportQuery, @Res() res: Response): Promise<void> {
    const { format } = q;
    const { rows, key } = await this.scope.read(req, projectId, async (tx, project) => {
      const cases = (await tx.query<TestCaseView>(`${SELECT} WHERE ${FILTER} ORDER BY c.number`, filterArgs(projectId, q))).rows;
      const steps = await tx.query<{ id: string; action: string; expected: string }>(
        `SELECT test_case_id AS id, action, expected_result AS expected FROM test_steps WHERE test_case_id = ANY($1::uuid[]) ORDER BY test_case_id, position`, [cases.map((c) => c.id)]);
      const byCase = Map.groupBy(steps.rows, (s) => s.id);
      const out: Cell[][] = [COLUMNS];
      for (const c of cases) {
        const own = byCase.get(c.id) ?? [];
        out.push([`${project.key}-TC-${c.number}`, c.title, c.suiteName, c.preconditions, c.testData, c.priority, c.severity, c.tags.join('; '), c.automationStatus,
          own[0]?.action ?? '', own[0]?.expected ?? '']);
        for (const s of own.slice(1)) out.push([...Array<Cell>(9).fill(''), s.action, s.expected]);
      }
      return { rows: out, key: project.key };
    });
    res.attachment(`${key}-test-cases.${format}`).type(MIME[format]).send(format === 'csv' ? toCsv(rows) : await toXlsx(rows, 'Test cases'));
  }

  /** Reads the export layout. A row without a title adds a step to the case above. Everything is imported as new drafts, or nothing is. */
  @Post('test-cases/import') @HttpCode(200) @RequirePermission('testcase.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5_000_000, files: 1 } }))
  async import(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @UploadedFile() file?: Express.Multer.File): Promise<{ imported: number }> {
    if (!file) throw new BadRequestException('Choose a file.');
    const errors: string[] = [];
    const cases: (CreateTestCase & { suite: string; steps: StepInput[] })[] = [];
    for (const row of await readTable(file, ['title'])) {
      const pick = (header: string, allowed: string[], fallback: string) => {
        const value = row.get(header).toLowerCase() || fallback;
        if (!allowed.includes(value)) errors.push(`Row ${row.line}: ${header} must be ${allowed.join(', ')}`);
        return value;
      };
      const title = row.get('title');
      if (title.length > 300) errors.push(`Row ${row.line}: title is longer than 300 characters`);
      if (title) {
        cases.push({
          title, suite: row.get('suite'), preconditions: row.get('preconditions'), testData: row.get('test data'),
          priority: pick('priority', LEVELS, 'medium'), severity: pick('severity', LEVELS, 'medium'), automationStatus: pick('automation', AUTOMATION, 'manual'),
          tags: [...new Set(row.get('tags').split(/[;,]/).map((t) => t.trim()).filter(Boolean))], steps: [],
        });
      } else if (!cases.length) errors.push(`Row ${row.line}: title is missing`);
      const action = row.get('step');
      const expectedResult = row.get('expected result');
      if (action) cases.at(-1)?.steps.push({ action, expectedResult });
      else if (expectedResult || !title) errors.push(`Row ${row.line}: step is missing`);
    }
    if (!cases.length) errors.push('The file has no test cases');
    if (errors.length) throw new BadRequestException(errors.slice(0, 20));
    return this.scope.write(req, projectId, async (tx, log) => {
      const suites = new Map<string, string>();
      for (const name of new Set(cases.map((c) => c.suite).filter(Boolean))) {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO test_suites (project_id, name) VALUES ($1, $2) ON CONFLICT (project_id, lower(name)) DO UPDATE SET name = test_suites.name RETURNING id`, [projectId, name]);
        suites.set(name, rows[0]!.id);
      }
      for (const { suite, ...c } of cases) await insertTestCase(tx, projectId, req.actor.id, { ...c, suiteId: suites.get(suite) }, 'import');
      await log('test_case.imported', undefined, { count: cases.length });
      return { imported: cases.length };
    });
  }

  @Get('test-cases/:id')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const testCase = found((await tx.query<TestCaseView>(`${SELECT} WHERE c.project_id = $1 AND c.id = $2`, [projectId, id])).rows[0], 'Test case');
      const steps = await tx.query<{ position: number; action: string; expectedResult: string }>(
        'SELECT position, action, expected_result AS "expectedResult" FROM test_steps WHERE test_case_id = $1 ORDER BY position', [id]);
      const requirements = await tx.query<{ id: string; number: number; title: string }>(
        'SELECT r.id, r.number, r.title FROM requirement_test_cases l JOIN requirements r ON r.id = l.requirement_id WHERE l.test_case_id = $1 ORDER BY r.number', [id]);
      const history = await tx.query<{ id: string; number: number; status: string; kind: string; executedBy: string | null; finishedAt: Date | null }>(
        `SELECT e.id, e.number, e.status, e.kind, u.display_name AS "executedBy", e.finished_at AS "finishedAt" FROM test_executions e
         LEFT JOIN users u ON u.id = e.executed_by WHERE e.test_case_id = $1 ORDER BY e.number DESC LIMIT 50`, [id]);
      return { ...testCase, steps: steps.rows, requirements: requirements.rows, history: history.rows };
    });
  }

  @Post('test-cases') @RequirePermission('testcase.manage')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: CreateTestCase): Promise<{ id: string; number: number }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const created = await insertTestCase(tx, projectId, req.actor.id, body, 'manual');
      await log('test_case.created', created.id, { title: body.title });
      return created;
    });
  }

  @Patch('test-cases/:id') @HttpCode(204) @RequirePermission('testcase.manage')
  update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateTestCase): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await requireIds(tx, 'test_suites', projectId, [body.suiteId]);
      const { rowCount } = await tx.query(
        `UPDATE test_cases SET title = coalesce($3, title), suite_id = CASE WHEN $4 THEN $5 ELSE suite_id END, preconditions = coalesce($6, preconditions),
           test_data = coalesce($7, test_data), priority = coalesce($8, priority), severity = coalesce($9, severity), tags = coalesce($10, tags),
           automation_status = coalesce($11, automation_status), status = coalesce($12, status) WHERE project_id = $1 AND id = $2`,
        [projectId, id, body.title?.trim() ?? null, body.suiteId !== undefined, body.suiteId ?? null, body.preconditions ?? null, body.testData ?? null,
          body.priority ?? null, body.severity ?? null, body.tags ?? null, body.automationStatus ?? null, body.status ?? null]);
      found(rowCount || undefined, 'Test case');
      await replaceChildren(tx, projectId, id, body);
      await log('test_case.updated', id, { fields: Object.keys(body), ...(body.status ? { status: body.status } : {}) });
    });
  }
}

export async function insertTestCase(tx: Tx, projectId: string, userId: string, body: CreateTestCase, source: string): Promise<{ id: string; number: number }> {
  await requireIds(tx, 'test_suites', projectId, [body.suiteId]);
  const { rows } = await tx.query<{ id: string; number: number }>(
    `INSERT INTO test_cases (project_id, title, suite_id, preconditions, test_data, priority, severity, tags, automation_status, source, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, number`,
    [projectId, body.title.trim(), body.suiteId ?? null, body.preconditions ?? '', body.testData ?? '', body.priority ?? 'medium', body.severity ?? 'medium',
      body.tags ?? [], body.automationStatus ?? 'manual', source, userId]);
  await replaceChildren(tx, projectId, rows[0]!.id, body);
  return rows[0]!;
}

async function replaceChildren(tx: Tx, projectId: string, id: string, body: UpdateTestCase): Promise<void> {
  if (body.steps) {
    await tx.query('DELETE FROM test_steps WHERE test_case_id = $1', [id]);
    await tx.query(
      `INSERT INTO test_steps (test_case_id, project_id, position, action, expected_result)
       SELECT $1, $2, n, a, e FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS t(a, e, n)`,
      [id, projectId, body.steps.map((s) => s.action.trim()), body.steps.map((s) => s.expectedResult?.trim() ?? '')]);
  }
  if (body.requirementIds) {
    await requireIds(tx, 'requirements', projectId, body.requirementIds);
    await tx.query('DELETE FROM requirement_test_cases WHERE test_case_id = $1', [id]);
    await tx.query('INSERT INTO requirement_test_cases (requirement_id, test_case_id, project_id) SELECT r, $1, $2 FROM unnest($3::uuid[]) r', [id, projectId, body.requirementIds]);
  }
}

const FILTER = `c.project_id = $1 AND ($2::text IS NULL OR c.status = $2) AND ($3::uuid IS NULL OR c.suite_id = $3)
  AND ($4::text IS NULL OR $4 = ANY(c.tags)) AND ($5::text IS NULL OR c.title ILIKE $5)`;
const filterArgs = (projectId: string, q: TestCaseQuery) => [projectId, q.status ?? null, q.suiteId ?? null, q.tag ?? null, likePattern(q.search)];
