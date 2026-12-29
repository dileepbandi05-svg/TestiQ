import { BadRequestException, ConflictException } from '@nestjs/common';
import { decryptSecret } from '../common/secrets.js';
import type { Tx } from '../db/db.service.js';
import { found } from '../qa/project-scope.js';
import type { ServiceDefinition } from './services.controller.js';
import { connectionContext, secretContext } from './services.controller.js';

/** The tests as they were when the run was requested. Later edits do not change a waiting job. */
export interface ServiceSettings {
  collectionId: string; collection: string; connection: string | null;
  /** The build that an Android run uses. */
  app?: { id: string; name: string; package: string | null; fileName: string | null };
  tests: { id: string; name: string; definition: ServiceDefinition }[];
}
export const SERVICE_KINDS = ['api', 'database', 'performance', 'visual', 'android'];
export const isServiceRun = (type: string): boolean => SERVICE_KINDS.some((kind) => type === `${kind}.run`);

export async function planServiceRun(tx: Tx, projectId: string, environmentId: string, collectionId: string, testIds?: string[]): Promise<{ title: string; settings: ServiceSettings }> {
  const collection = found((await tx.query<{ kind: string; name: string; connection: string | null }>('SELECT kind, name, connection FROM service_collections WHERE project_id = $1 AND id = $2', [projectId, collectionId])).rows[0], 'Collection');
  const { rows: tests } = await tx.query<ServiceSettings['tests'][number]>(
    'SELECT id, name, definition FROM service_tests WHERE collection_id = $1 AND ($2::uuid[] IS NULL OR id = ANY($2)) ORDER BY position', [collectionId, testIds ?? null]);
  if (testIds && tests.length !== testIds.length) throw new BadRequestException('Some of these tests are not in this collection.');
  if (!tests.length) throw new BadRequestException('This collection has no tests yet.');
  const app = collection.kind === 'android' ? (await tx.query<NonNullable<ServiceSettings['app']>>(
    'SELECT id, name, package, file_name AS "fileName" FROM android_apps WHERE project_id = $1 AND lower(name) = lower($2) ORDER BY created_at DESC LIMIT 1', [projectId, collection.connection])).rows[0] : undefined;
  if (collection.kind === 'android' && !app) throw new ConflictException(`This project has no app named "${collection.connection}". Add it on the page Android Testing.`);
  if (collection.kind === 'database' && collection.connection && !(await connectionRow(tx, environmentId, collection.connection))) {
    throw new ConflictException(`This environment has no database connection named "${collection.connection}". An Admin Tester can add it.`);
  }
  return {
    title: testIds && tests.length === 1 ? `${collection.name}: ${tests[0]!.name}` : collection.name,
    settings: { collectionId, collection: collection.name, connection: collection.kind === 'database' ? collection.connection : null, ...(app && { app }), tests },
  };
}

async function connectionRow(tx: Tx, environmentId: string, name: string) {
  return (await tx.query<{ id: string; engine: string; host: string; port: number; database: string; username: string; password_enc: Buffer | null; tls: string }>(
    'SELECT id, engine, host, port, database_name AS database, username, password_enc, tls FROM database_connections WHERE environment_id = $1 AND lower(name) = lower($2)', [environmentId, name])).rows[0];
}

/** What only the worker that claimed the job gets. Never stored with the job. */
export async function serviceAccess(tx: Tx, environmentId: string, settings: ServiceSettings, key: Buffer) {
  const { rows } = await tx.query<{ name: string; value_enc: Buffer }>('SELECT name, value_enc FROM environment_secrets WHERE environment_id = $1', [environmentId]);
  const row = settings.connection ? await connectionRow(tx, environmentId, settings.connection) : undefined;
  const { id, password_enc, ...address } = row ?? { id: '', password_enc: null };
  return {
    secrets: Object.fromEntries(rows.map((s) => [s.name, decryptSecret(s.value_enc, key, secretContext(environmentId, s.name))])),
    connection: row ? { ...address, password: password_enc && decryptSecret(password_enc, key, connectionContext(id)) } : null,
  };
}
