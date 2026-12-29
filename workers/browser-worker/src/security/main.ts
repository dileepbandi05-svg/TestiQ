import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearWorkspaces } from '../sandbox.js';
import { serve } from '../serve.js';
import { runScan, VERSIONS } from './run.js';

// Security scans. The scanners are separate programs in the image, at the versions that its Dockerfile pins.
const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string };
await clearWorkspaces();
const id = await serve({
  kind: 'security', version, capabilities: { 'OWASP ZAP': VERSIONS.zap, Trivy: VERSIONS.trivy, Gitleaks: VERSIONS.gitleaks },
  handlers: { 'security.run': runScan }, secrets: (job) => Object.values(job.secrets ?? {}),
});
console.log(`Worker ${id} is ready (security scans)`);
