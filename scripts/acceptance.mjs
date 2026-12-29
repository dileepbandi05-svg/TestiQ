// Clean-installation acceptance test. Creates a separate, disposable TEST IQ (its own
// database volume and port), runs tests/ against it and removes it. Your own data is not touched.
// Usage: node scripts/acceptance.mjs [--keep]
//   QORVEX_COMPOSE_EXTRA=<file> adds a compose override, e.g. for a build behind a proxy.
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const envFile = '.env.acceptance';
const extra = process.env.QORVEX_COMPOSE_EXTRA;
const compose = ['compose', '-p', 'qorvex-acceptance', '--env-file', envFile, '-f', 'docker-compose.yml', '-f', 'tests/compose.yml', ...(extra ? ['-f', extra] : [])];
const run = (cmd, args, options = {}) =>
  spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' && cmd !== 'docker' && cmd !== 'node', ...options }).status ?? 1;

const cleanUp = () => {
  if (existsSync(join(root, envFile))) run('docker', [...compose, 'down', '-v']);
  rmSync(join(root, envFile), { force: true });
};

cleanUp(); // leftovers of an interrupted run
// The smaller model is enough to test the whole path, and faster. Its volume stays for the next run.
process.env.QORVEX_AI_MODELS ??= 'qwen3.5-2b';
spawnSync('docker', ['volume', 'create', 'qorvex-acceptance-models'], { stdio: 'ignore' });
let status = run('node', ['scripts/setup.mjs', 'admin@example.test', 'Test Admin', '18080'], {
  env: { ...process.env, QORVEX_ENV_FILE: envFile }, stdio: ['ignore', 'ignore', 'inherit'],
});
status ||= run('docker', [...compose, 'build', 'init', 'web', 'browser-worker', 'service-worker', 'api-worker', 'security-worker', 'ai-engine']);
status ||= run('docker', [...compose, 'up', '-d', '--wait', 'web', 'browser-worker', 'service-worker', 'android-worker', 'api-worker', 'security-worker', 'ai-engine', 'sample-site', 'weak-site', 'sample-postgres', 'sample-mysql']);
status ||= run('docker', [...compose, 'run', '--rm', 'ai-models']);
status ||= run('npx', ['playwright', 'test'], { cwd: join(root, 'tests') });
if (status && existsSync(join(root, envFile))) run('docker', [...compose, 'logs', '--tail', '60', 'init', 'backend', 'browser-worker', 'service-worker', 'api-worker', 'security-worker', 'ai-engine']);
if (!process.argv.includes('--keep')) cleanUp();
process.exit(status);
