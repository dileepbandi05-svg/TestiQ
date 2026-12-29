// Saves everything that belongs to this installation, and puts it back.
//   node scripts/backup.mjs [--to <folder>] [--keep <number>]    saves into backups/<date and time>/
//   node scripts/backup.mjs verify <backup>                      checks that a backup is complete and unchanged
//   node scripts/backup.mjs restore <backup> [--replace]         puts a backup back; --replace overwrites what is there, after saving it
// A backup holds the settings file with all secrets, so keep it as safe as the server. QORVEX_ENV_FILE and QORVEX_COMPOSE select another installation.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

const root = join(import.meta.dirname, '..');
const envFile = join(root, process.env.QORVEX_ENV_FILE ?? '.env');
const compose = ['compose', '--env-file', envFile, ...(process.env.QORVEX_COMPOSE ?? '').split(' ').filter(Boolean)];
const DATABASES = ['qorvex', 'keycloak'];
const NAME = /^\d{4}-\d\d-\d\d-\d{6}(-before-restore)?$/;

const docker = (args, options = {}) => {
  const done = spawnSync('docker', [...compose, ...args], { cwd: root, encoding: 'utf8', maxBuffer: 50_000_000, ...options });
  if (done.status) throw new Error(`docker ${args.slice(0, 4).join(' ')} failed.\n${(done.stderr || done.error?.message || '').trim().split('\n').slice(-6).join('\n')}`);
  return (done.stdout ?? '').trim();
};
/** Runs a program in a container with a file as its output or input. */
const stream = async (args, { to, from }) => {
  const child = spawn('docker', [...compose, ...args], { cwd: root, stdio: [from ? 'pipe' : 'ignore', to ? 'pipe' : 'ignore', 'pipe'] });
  let said = '';
  child.stderr.setEncoding('utf8').on('data', (d) => { said = (said + d).slice(-4000); });
  const ended = new Promise((done, fail) => { child.once('close', done); child.once('error', fail); });
  await Promise.all([to && pipeline(child.stdout, createWriteStream(to, { mode: 0o600, flags: 'wx' })), from && pipeline(createReadStream(from), child.stdin).catch(() => {})].filter(Boolean));
  const code = await ended;
  if (code) throw new Error(`${args.slice(0, 4).join(' ')} ended with ${code}.\n${said.trim()}`);
};
const hash = async (file) => { const h = createHash('sha256'); await pipeline(createReadStream(file), h); return h.digest('hex'); };
const settings = (file) => Object.fromEntries(readFileSync(file, 'utf8').split('\n').map((l) => /^([A-Z_]+)=(.*?)\r?$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
const psql = (database, sql) => docker(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-Atc', sql]);
const size = (bytes) => bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`;
const COUNTS = `SELECT json_build_object('projects', (SELECT count(*) FROM projects), 'users', (SELECT count(*) FROM users), 'testCases', (SELECT count(*) FROM test_cases), 'runs', (SELECT count(*) FROM automation_jobs), 'evidence', (SELECT count(*) FROM test_evidence), 'migrations', (SELECT count(*) FROM schema_history WHERE kind = 'migration'))`;

async function save(folder, suffix = '') {
  if (!existsSync(envFile)) throw new Error('There is no installation here: .env is missing.');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const now = new Date(), two = (n) => String(n).padStart(2, '0');
  const name = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}${suffix}`;
  const target = join(folder, name), part = `${target}.unfinished`;
  mkdirSync(part, { mode: 0o700 });
  try {
    const counts = JSON.parse(psql('qorvex', COUNTS));
    // The databases first. A file that is stored in between is then in the backup without its record, which does no harm.
    for (const d of DATABASES) await stream(['exec', '-T', 'postgres', 'pg_dump', '-U', 'postgres', '-Fc', '-d', d], { to: join(part, `${d}.dump`) });
    await stream(['exec', '-T', 'backend', 'tar', '-C', '/data/evidence', '-czf', '-', '.'], { to: join(part, 'evidence.tar.gz') });
    copyFileSync(envFile, join(part, 'settings.env'));
    const files = {};
    for (const f of readdirSync(part)) files[f] = { bytes: statSync(join(part, f)).size, sha256: await hash(join(part, f)) };
    writeFileSync(join(part, 'backup.json'), JSON.stringify({ madeAt: now.toISOString(), counts, files }, null, 1), { mode: 0o600 });
    // Only a finished backup gets its real name.
    renameSync(part, target);
    console.log(`Saved to ${target} (${size(Object.values(files).reduce((n, f) => n + f.bytes, 0))}): ${counts.projects} projects, ${counts.users} users, ${counts.testCases} test cases, ${counts.runs} runs, ${counts.evidence} evidence files.`);
    return target;
  } catch (e) { rmSync(part, { recursive: true, force: true }); throw e; }
}

async function verify(folder) {
  if (!existsSync(join(folder, 'backup.json'))) throw new Error(`${folder} is not a complete backup.`);
  const about = JSON.parse(readFileSync(join(folder, 'backup.json'), 'utf8'));
  for (const f of [...DATABASES.map((d) => `${d}.dump`), 'evidence.tar.gz', 'settings.env']) {
    if (!existsSync(join(folder, f)) || !about.files[f] || await hash(join(folder, f)) !== about.files[f].sha256) throw new Error(`${f} is missing or was changed since the backup was made. This backup is not used.`);
  }
  return about;
}

async function restore(folder, replace) {
  const about = await verify(folder);
  if (!existsSync(envFile)) { copyFileSync(join(folder, 'settings.env'), envFile); console.log(`${basename(envFile)} was put back.`); }
  const [now, then] = [settings(envFile), settings(join(folder, 'settings.env'))];
  if (now.QORVEX_ENCRYPTION_KEY !== then.QORVEX_ENCRYPTION_KEY) throw new Error(`QORVEX_ENCRYPTION_KEY in ${basename(envFile)} is not the one of this backup, so stored passwords could not be read. To move the backup to this computer, rename ${basename(envFile)} first; the one of the backup is then used.`);
  docker(['up', '-d', '--wait', 'postgres']);
  const filled = psql('postgres', `SELECT 1 FROM pg_database WHERE datname = 'qorvex'`) && psql('qorvex', `SELECT to_regclass('public.users') IS NOT NULL`) === 't' && psql('qorvex', 'SELECT count(*) FROM projects') !== '0';
  if (filled && !replace) throw new Error('This installation already has projects. Use --replace to overwrite them. They are saved first.');
  if (filled) { console.log('Saving what is there now.'); docker(['up', '-d', '--wait', 'backend']); await save(join(root, 'backups'), '-before-restore'); }
  // Nobody may work with the data while it is replaced.
  const others = docker(['ps', '--services']).split('\n').filter((s) => s && s !== 'postgres');
  if (others.length) docker(['stop', ...others]);
  for (const d of DATABASES) {
    docker(['exec', '-T', 'postgres', 'dropdb', '-U', 'postgres', '--if-exists', '--force', d]);
    await stream(['exec', '-T', 'postgres', 'pg_restore', '-U', 'postgres', '--exit-on-error', '-C', '-d', 'postgres'], { from: join(folder, `${d}.dump`) });
  }
  // The passwords of the database users come from .env, which may be newer than the database volume.
  const password = (name) => now[name].replace(/'/g, "''");
  docker(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], { input: `ALTER ROLE qorvex_owner PASSWORD '${password('QORVEX_OWNER_PASSWORD')}'; ALTER ROLE qorvex_app PASSWORD '${password('QORVEX_APP_PASSWORD')}'; ALTER ROLE keycloak PASSWORD '${password('KEYCLOAK_DB_PASSWORD')}';` });
  await stream(['run', '--rm', '-T', '--no-deps', '-u', '0', 'backend', 'sh', '-c', 'find /data/evidence -mindepth 1 -delete && tar -C /data/evidence -xzf -'], { from: join(folder, 'evidence.tar.gz') });
  const counts = JSON.parse(psql('qorvex', COUNTS));
  for (const [what, n] of Object.entries(about.counts)) if (counts[what] !== n) throw new Error(`After restoring, the number of ${what} is ${counts[what]} and not ${n}.`);
  console.log(`Restored the backup of ${about.madeAt}: ${counts.projects} projects, ${counts.users} users, ${counts.testCases} test cases, ${counts.runs} runs. Now start everything with: docker compose up -d`);
}

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
try {
  const to = resolve(root, option('--to') ?? 'backups'), keep = option('--keep');
  const replace = args.includes('--replace') && !!args.splice(args.indexOf('--replace'), 1);
  const [command, folder] = args;
  if (keep !== undefined && !/^[1-9]\d*$/.test(keep)) throw new Error('--keep needs a number.');
  if (!command) {
    await save(to);
    // Older ones go only after the new one is complete, and never something that this program did not make.
    if (keep) for (const old of readdirSync(to).filter((n) => NAME.test(n) && !n.endsWith('-before-restore') && existsSync(join(to, n, 'backup.json'))).sort().reverse().slice(Number(keep))) { rmSync(join(to, old), { recursive: true }); console.log(`Removed the older backup ${old}.`); }
  } else if (command === 'verify' && folder) { const about = await verify(resolve(folder)); console.log(`Complete and unchanged. Made ${about.madeAt}, ${about.counts.projects} projects, ${about.counts.runs} runs.`); }
  else if (command === 'restore' && folder) await restore(resolve(folder), replace);
  else throw new Error('Usage: node scripts/backup.mjs [--to <folder>] [--keep <number>] | verify <backup> | restore <backup> [--replace]');
} catch (e) { console.error(e.message); process.exit(1); }
