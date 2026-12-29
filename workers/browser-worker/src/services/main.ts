import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '../serve.js';
import { runApiTests } from './api-tests.js';
import { runDatabaseTests } from './database-tests.js';
import { runLoadTests } from './load.js';

// Runs API, database and load tests. They are data, not code, so this worker needs no browser and no sandbox.
const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string };
const id = await serve({
  kind: 'services', version, capabilities: { protocols: ['http', 'https'], databases: ['postgresql', 'mysql'] },
  handlers: { 'api.run': runApiTests, 'database.run': runDatabaseTests, 'performance.run': runLoadTests },
  secrets: (job) => [job.connection?.password ?? null, ...Object.values(job.secrets ?? {})],
});
console.log(`Worker ${id} is ready (API, database and load tests)`);
