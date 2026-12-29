import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearWorkspaces } from '../sandbox.js';
import { serve } from '../serve.js';
import { runJavaTests } from './run.js';

// Runs API tests in Java. They are code, so each job runs as another user, like the scripts of the browser worker.
const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string };
const java = /version "([\d.]+)/.exec(String(execFileSync('sh', ['-c', 'java -version 2>&1'])))?.[1] ?? '';
await clearWorkspaces();
const id = await serve({
  kind: 'java', version, capabilities: { java, libraries: ['Rest Assured', 'TestNG', 'Allure', 'Cucumber'] },
  handlers: { 'java.run': runJavaTests }, secrets: (job) => Object.values(job.secrets ?? {}),
});
console.log(`Worker ${id} is ready (Java API tests)`);
