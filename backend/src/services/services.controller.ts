import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { RequirePermission } from '../auth/auth.guard.js';
import { markAutomated } from '../automation/scripts.controller.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import { encryptSecret } from '../common/secrets.js';
import { CONFIG, type AppConfig } from '../config.js';
import type { Tx } from '../db/db.service.js';
import { found, paginate, ProjectScope, requireIds } from '../qa/project-scope.js';
import { AndroidDefinition, ApiDefinition, DatabaseDefinition, PerformanceDefinition, requireValid, requireValidLoad, requireValidPage, requireValidSteps, RESERVED, VARIABLE, VisualDefinition } from './definitions.js';

const KINDS = ['api', 'database', 'performance', 'visual', 'android'];
export type ServiceDefinition = ApiDefinition | DatabaseDefinition | PerformanceDefinition | VisualDefinition | AndroidDefinition;

export class CollectionQuery extends PageQuery {
  @IsIn(KINDS)
  kind: string;
}
export class UpdateCollection {
  @IsString() @Length(1, 120) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;
  @IsOptional() @IsString() @MaxLength(4000)
  description?: string;
  /** For database tests: the name of a connection of the environment they run in. For Android tests: the name of the app. */
  @IsOptional() @IsString() @Length(1, 60) @Matches(/\S/)
  connection?: string;
}
export class CreateCollection extends UpdateCollection {
  @IsIn(KINDS)
  kind: string;
}
export class ServiceTestInput {
  @IsString() @Length(1, 200) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;
  /** Every run is then recorded in the history of this test case. */
  @IsOptional() @IsUUID()
  testCaseId?: string | null;
  /** For a collection of the kind api. */
  @IsOptional() @ValidateNested() @Type(() => ApiDefinition)
  api?: ApiDefinition;
  /** For a collection of the kind database. */
  @IsOptional() @ValidateNested() @Type(() => DatabaseDefinition)
  database?: DatabaseDefinition;
  /** For a collection of the kind performance. */
  @IsOptional() @ValidateNested() @Type(() => PerformanceDefinition)
  performance?: PerformanceDefinition;
  /** For a collection of the kind visual. */
  @IsOptional() @ValidateNested() @Type(() => VisualDefinition)
  visual?: VisualDefinition;
  /** For a collection of the kind android. */
  @IsOptional() @ValidateNested() @Type(() => AndroidDefinition)
  android?: AndroidDefinition;
}
export class TestOrder {
  @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID(undefined, { each: true })
  ids: string[];
}
export class SecretInput {
  /** Write-only. */
  @IsString() @Length(1, 10_000)
  value: string;
}
export class ConnectionInput {
  @IsUUID()
  environmentId: string;
  @IsString() @Length(1, 60) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;
  @IsIn(['postgresql', 'mysql'])
  engine: string;
  @Matches(/^[A-Za-z0-9._:-]{1,253}$/, { message: 'Enter a host name or an IP address, without a port.' })
  host: string;
  @IsInt() @Min(1) @Max(65535)
  port: number;
  @IsString() @Length(1, 128)
  database: string;
  @IsString() @Length(1, 128)
  username: string;
  /** Write-only. Missing keeps the stored password, null removes it. */
  @ValidateIf((_, value) => value !== undefined && value !== null) @IsString() @Length(1, 1000)
  password?: string | null;
  @IsIn(['off', 'require', 'verify'])
  tls: string;
}
export class CollectionView {
  id: string; kind: string; name: string; description: string; connection: string | null; testCount: number; createdBy: string | null; updatedAt: Date;
  lastJobId: string | null; lastStatus: string | null;
}
export class ConnectionView {
  id: string; environmentId: string; environmentName: string; name: string; engine: string; host: string; port: number; database: string; username: string; hasPassword: boolean; tls: string;
}

const COLLECTION = `SELECT c.id, c.kind, c.name, c.description, c.connection, (SELECT count(*)::int FROM service_tests t WHERE t.collection_id = c.id) AS "testCount",
  u.display_name AS "createdBy", c.updated_at AS "updatedAt", last.id AS "lastJobId", last.status AS "lastStatus"
  FROM service_collections c LEFT JOIN users u ON u.id = c.created_by
  LEFT JOIN LATERAL (SELECT j.id, j.status FROM automation_jobs j WHERE j.project_id = c.project_id AND j.type = c.kind || '.run' AND j.settings->>'collectionId' = c.id::text ORDER BY j.number DESC LIMIT 1) last ON true`;
const CONNECTION = `SELECT d.id, d.environment_id AS "environmentId", e.name AS "environmentName", d.name, d.engine, d.host, d.port, d.database_name AS database, d.username,
  d.password_enc IS NOT NULL AS "hasPassword", d.tls FROM database_connections d JOIN environments e ON e.id = d.environment_id`;

/** Collections of API, database, performance and visual tests, and what they need from an environment. They run as jobs, see JobsController. */
@ApiTags('API, database, performance and visual tests') @ApiBearerAuth()
@Controller('projects/:projectId/services')
export class ServicesController {
  constructor(private readonly scope: ProjectScope, @Inject(CONFIG) private readonly config: AppConfig) {}

  @Get('collections') @RequirePermission('automation.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: CollectionQuery): Promise<Page<CollectionView>> {
    return this.scope.read(req, projectId, (tx) => paginate<CollectionView>(tx, `${COLLECTION} WHERE c.project_id = $1 AND c.kind = $2 AND ($3::text IS NULL OR c.name ILIKE $3)`,
      [projectId, q.kind, likePattern(q.search)], 'lower(name), id', q));
  }

  @Get('collections/:id') @RequirePermission('automation.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const collection = found((await tx.query<CollectionView>(`${COLLECTION} WHERE c.project_id = $1 AND c.id = $2`, [projectId, id])).rows[0], 'Collection');
      const { rows: tests } = await tx.query<{ id: string; name: string; definition: ServiceDefinition; testCaseId: string | null; testCaseNumber: number | null; testCaseTitle: string | null; lastStatus: string | null }>(
        `SELECT t.id, t.name, t.definition, t.test_case_id AS "testCaseId", c.number AS "testCaseNumber", c.title AS "testCaseTitle",
           (SELECT r.status FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id WHERE r.project_id = t.project_id AND r.key = t.id::text ORDER BY j.number DESC LIMIT 1) AS "lastStatus"
         FROM service_tests t LEFT JOIN test_cases c ON c.id = t.test_case_id WHERE t.collection_id = $1 ORDER BY t.position`, [id]);
      return { ...collection, tests };
    });
  }

  @Post('collections') @RequirePermission('automation.manage')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: CreateCollection): Promise<{ id: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ id: string }>(
        'INSERT INTO service_collections (project_id, kind, name, description, connection, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [projectId, body.kind, body.name.trim(), body.description ?? '', connectionOf(body.kind, body.connection), req.actor.id]);
      await log('collection.created', rows[0]!.id, { kind: body.kind, name: body.name });
      return rows[0]!;
    });
  }

  @Put('collections/:id') @HttpCode(204) @RequirePermission('automation.manage')
  update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateCollection): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { kind } = await lockCollection(tx, projectId, id);
      await tx.query('UPDATE service_collections SET name = $2, description = $3, connection = $4 WHERE id = $1',
        [id, body.name.trim(), body.description ?? '', connectionOf(kind, body.connection)]);
      await log('collection.updated', id, { name: body.name });
    });
  }

  /** Earlier runs keep their results, because they hold a copy of the tests. */
  @Delete('collections/:id') @HttpCode(204) @RequirePermission('automation.manage')
  remove(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ name: string }>('DELETE FROM service_collections WHERE project_id = $1 AND id = $2 RETURNING name', [projectId, id]);
      await log('collection.deleted', id, found(rows[0], 'Collection'));
    });
  }

  @Post('collections/:id/tests') @RequirePermission('automation.manage')
  addTest(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: ServiceTestInput): Promise<{ id: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { kind } = await lockCollection(tx, projectId, id);
      const definition = await checked(tx, projectId, kind, body);
      const { rows: [count] } = await tx.query<{ n: number; last: number }>('SELECT count(*)::int AS n, coalesce(max(position), 0) AS last FROM service_tests WHERE collection_id = $1', [id]);
      if (count!.n >= 500) throw new BadRequestException('A collection holds at most 500 tests.');
      const { rows } = await tx.query<{ id: string }>(
        'INSERT INTO service_tests (project_id, collection_id, position, name, definition, test_case_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [projectId, id, count!.last + 1, body.name.trim(), JSON.stringify(definition), body.testCaseId ?? null]);
      await log('service_test.created', rows[0]!.id, { collection: id, name: body.name });
      return rows[0]!;
    });
  }

  @Put('collections/:id/tests/:testId') @HttpCode(204) @RequirePermission('automation.manage')
  updateTest(
    @Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string,
    @Param('testId', ParseUUIDPipe) testId: string, @Body() body: ServiceTestInput,
  ): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { kind } = await lockCollection(tx, projectId, id);
      const definition = await checked(tx, projectId, kind, body);
      const { rowCount } = await tx.query('UPDATE service_tests SET name = $3, definition = $4, test_case_id = $5 WHERE collection_id = $1 AND id = $2',
        [id, testId, body.name.trim(), JSON.stringify(definition), body.testCaseId ?? null]);
      if (!rowCount) throw new NotFoundException('Test not found.');
      await log('service_test.updated', testId, { collection: id, name: body.name });
    });
  }

  @Delete('collections/:id/tests/:testId') @HttpCode(204) @RequirePermission('automation.manage')
  removeTest(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Param('testId', ParseUUIDPipe) testId: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await lockCollection(tx, projectId, id);
      const { rows } = await tx.query<{ name: string }>('DELETE FROM service_tests WHERE collection_id = $1 AND id = $2 RETURNING name', [id, testId]);
      await log('service_test.deleted', testId, { collection: id, ...found(rows[0], 'Test') });
    });
  }

  /** Sets the order in which the tests run. Takes all tests of the collection. */
  @Put('collections/:id/order') @HttpCode(204) @RequirePermission('automation.manage')
  order(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: TestOrder): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await lockCollection(tx, projectId, id);
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM service_tests WHERE collection_id = $1', [id]);
      if (rows.length !== body.ids.length || rows.some((r) => !body.ids.includes(r.id))) throw new BadRequestException('The tests of this collection have changed. Load the page again.');
      await tx.query('UPDATE service_tests t SET position = o.n FROM unnest($2::uuid[]) WITH ORDINALITY o(id, n) WHERE t.id = o.id AND t.collection_id = $1', [id, body.ids]);
      await log('collection.reordered', id);
    });
  }

  /** Makes the picture of this result the one that later runs in the same environment must match. */
  @Put('results/:resultId/baseline') @HttpCode(204) @RequirePermission('automation.manage')
  approve(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('resultId', ParseUUIDPipe) resultId: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const result = found((await tx.query<{ job_id: string; environment_id: string | null; title: string; test_id: string | null; evidence_id: string | null }>(
        `SELECT r.job_id, j.environment_id, r.title, t.id AS test_id, (SELECT e.id FROM test_evidence e WHERE e.result_id = r.id AND e.file_name LIKE '%-actual.png' LIMIT 1) AS evidence_id
         FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id LEFT JOIN service_tests t ON t.id::text = r.key AND t.project_id = r.project_id
         WHERE r.project_id = $1 AND r.id = $2 AND j.type = 'visual.run'`, [projectId, resultId])).rows[0], 'Result');
      if (!result.test_id || !result.environment_id) throw new ConflictException('The test or its environment was deleted.');
      if (!result.evidence_id) throw new ConflictException('This result has no picture to approve.');
      await tx.query(
        `INSERT INTO visual_baselines (test_id, environment_id, project_id, evidence_id, approved_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (test_id, environment_id) DO UPDATE SET evidence_id = excluded.evidence_id, approved_by = excluded.approved_by, approved_at = now()`,
        [result.test_id, result.environment_id, projectId, result.evidence_id, req.actor.id]);
      await log('baseline.approved', result.test_id, { test: result.title, environment: result.environment_id, job: result.job_id, evidence: result.evidence_id });
    });
  }

  /** Names only. A stored value is never returned. */
  @Get('secrets') @RequirePermission('automation.view')
  secrets(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<{ id: string; environmentId: string; environmentName: string; name: string; updatedAt: Date }>(
      `SELECT s.id, s.environment_id AS "environmentId", e.name AS "environmentName", s.name, s.updated_at AS "updatedAt"
       FROM environment_secrets s JOIN environments e ON e.id = s.environment_id WHERE s.project_id = $1 ORDER BY lower(e.name), s.name`, [projectId])).rows);
  }

  @Put('secrets/:environmentId/:name') @HttpCode(204) @RequirePermission('environment.manage')
  setSecret(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('environmentId', ParseUUIDPipe) environmentId: string, @Param('name') name: string, @Body() body: SecretInput): Promise<void> {
    if (!VARIABLE.test(name) || RESERVED.includes(name)) throw new BadRequestException(`Use letters, digits and _ for the name. ${RESERVED.join(', ')} are reserved.`);
    return this.scope.write(req, projectId, async (tx, log) => {
      await requireIds(tx, 'environments', projectId, [environmentId]);
      await tx.query(
        `INSERT INTO environment_secrets (project_id, environment_id, name, value_enc) VALUES ($1, $2, $3, $4)
         ON CONFLICT (environment_id, name) DO UPDATE SET value_enc = excluded.value_enc`,
        [projectId, environmentId, name, encryptSecret(body.value, this.config.encryptionKey, secretContext(environmentId, name))]);
      await log('secret.saved', environmentId, { name });
    });
  }

  @Delete('secrets/:environmentId/:name') @HttpCode(204) @RequirePermission('environment.manage')
  removeSecret(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('environmentId', ParseUUIDPipe) environmentId: string, @Param('name') name: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rowCount } = await tx.query('DELETE FROM environment_secrets WHERE project_id = $1 AND environment_id = $2 AND name = $3', [projectId, environmentId, name]);
      if (!rowCount) throw new NotFoundException('Secret not found.');
      await log('secret.deleted', environmentId, { name });
    });
  }

  @Get('connections') @RequirePermission('automation.view')
  connections(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string): Promise<ConnectionView[]> {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<ConnectionView>(`${CONNECTION} WHERE d.project_id = $1 ORDER BY lower(d.name), lower(e.name)`, [projectId])).rows);
  }

  @Post('connections') @RequirePermission('environment.manage')
  createConnection(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: ConnectionInput): Promise<{ id: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await requireIds(tx, 'environments', projectId, [body.environmentId]);
      const id = randomUUID();
      await tx.query(
        `INSERT INTO database_connections (id, project_id, environment_id, name, engine, host, port, database_name, username, password_enc, tls) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, projectId, body.environmentId, body.name.trim(), body.engine, body.host, body.port, body.database, body.username, this.seal(id, body.password), body.tls]);
      await log('connection.created', id, withoutPassword(body));
      return { id };
    });
  }

  /** A changed address needs the password again, so that a stored one cannot be sent to another server. */
  @Put('connections/:id') @HttpCode(204) @RequirePermission('environment.manage')
  updateConnection(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: ConnectionInput): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await requireIds(tx, 'environments', projectId, [body.environmentId]);
      const before = found((await tx.query<{ host: string; port: number; stored: boolean }>(
        'SELECT host, port, password_enc IS NOT NULL AS stored FROM database_connections WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Connection');
      if (before.stored && body.password === undefined && (before.host !== body.host || before.port !== body.port)) throw new BadRequestException('Enter the password again, because the server address has changed.');
      await tx.query(
        `UPDATE database_connections SET environment_id = $2, name = $3, engine = $4, host = $5, port = $6, database_name = $7, username = $8,
           password_enc = CASE WHEN $9 THEN $10 ELSE password_enc END, tls = $11 WHERE id = $1`,
        [id, body.environmentId, body.name.trim(), body.engine, body.host, body.port, body.database, body.username, body.password !== undefined, this.seal(id, body.password), body.tls]);
      await log('connection.updated', id, withoutPassword(body));
    });
  }

  @Delete('connections/:id') @HttpCode(204) @RequirePermission('environment.manage')
  removeConnection(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ name: string }>('DELETE FROM database_connections WHERE project_id = $1 AND id = $2 RETURNING name', [projectId, id]);
      await log('connection.deleted', id, found(rows[0], 'Connection'));
    });
  }

  private seal(id: string, password?: string | null): Buffer | null {
    return password ? encryptSecret(password, this.config.encryptionKey, connectionContext(id)) : null;
  }
}

/** Bind an encrypted value to its row, see encryptSecret. */
export const secretContext = (environmentId: string, name: string): string => `environment-secret:${environmentId}:${name}`;
export const connectionContext = (id: string): string => `database-connection:${id}`;

const withoutPassword = ({ password, ...rest }: ConnectionInput) => ({ ...rest, ...(password !== undefined && { passwordChanged: true }) });

function connectionOf(kind: string, connection?: string): string | null {
  if (kind !== 'database' && kind !== 'android') return null;
  if (!connection) throw new BadRequestException(kind === 'android' ? 'Name the app these tests use.' : 'Name the database connection these tests use.');
  return connection.trim();
}

async function lockCollection(tx: Tx, projectId: string, id: string): Promise<{ kind: string }> {
  return found((await tx.query<{ kind: string }>('SELECT kind FROM service_collections WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Collection');
}

async function checked(tx: Tx, projectId: string, kind: string, body: ServiceTestInput): Promise<ServiceDefinition> {
  const { api, database, performance, visual, android } = body;
  const definition = { api, database, performance, visual, android }[kind];
  if (!definition || [api, database, performance, visual, android].filter(Boolean).length > 1) throw new BadRequestException(`This collection holds ${kind === 'api' ? 'API' : kind} tests. Send only "${kind}".`);
  if (kind === 'visual') requireValidPage(visual!);
  else if (kind === 'performance') requireValidLoad(performance!);
  else if (kind === 'android') requireValidSteps(android!);
  else requireValid(kind === 'api' ? api! : database!);
  if (body.testCaseId) {
    await requireIds(tx, 'test_cases', projectId, [body.testCaseId]);
    await markAutomated(tx, body.testCaseId);
  }
  return definition;
}
