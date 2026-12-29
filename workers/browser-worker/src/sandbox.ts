import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { chmod, chown, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { lstatSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { chromium, type Browser } from '@playwright/test';

/**
 * Test scripts and web pages are not trusted. In the container this process runs as root with few capabilities and
 * starts everything that touches them as `pwuser`, without the worker's secrets. One job runs at a time, so all
 * processes of that user belong to the job and can be ended together.
 */
const ROOT = process.getuid?.() === 0;
const USER = ROOT ? await pwuser().catch(() => undefined) : undefined;
export const APP = join(import.meta.dirname, '..');
const WORK = process.env['QORVEX_WORK_DIR'] ?? '/work';

async function pwuser(): Promise<{ uid: number; gid: number }> {
  const [, , uid, gid] = (await readFile('/etc/passwd', 'utf8')).split('\n').find((l) => l.startsWith('pwuser:'))!.split(':');
  return { uid: Number(uid), gid: Number(gid) };
}

/** Removes what a job left behind when the worker was stopped in the middle of it. */
export async function clearWorkspaces(): Promise<void> {
  for (const name of await readdir(WORK)) if (/^[0-9a-f-]{36}$/.test(name)) await rm(join(WORK, name), { recursive: true, force: true });
}

export async function workspace(jobId: string): Promise<string> {
  if (ROOT && !USER) throw new Error('The user pwuser does not exist, so scripts cannot be isolated. Use the browser-worker image.');
  const dir = join(WORK, jobId);
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, 'project'), { recursive: true });
  await mkdir(join(dir, 'home'));
  await symlink(join(APP, 'node_modules'), join(dir, 'project', 'node_modules'));
  await chmod(dir, 0o700); // before the owner changes
  if (USER) for (const d of [dir, join(dir, 'project'), join(dir, 'home')]) await chown(d, USER.uid, USER.gid);
  return dir;
}

export async function giveToSandbox(path: string): Promise<void> { if (USER) await chown(path, USER.uid, USER.gid); }

/** Writes the files of a job into its project folder, which the sandbox user then owns. */
export async function writeProject(dir: string, files: { path: string; content: string }[]): Promise<void> {
  const project = join(dir, 'project');
  for (const file of files) {
    const folders = file.path.split('/').slice(0, -1);
    for (let n = 1; n <= folders.length; n++) {
      const folder = join(project, ...folders.slice(0, n));
      await mkdir(folder, { recursive: true });
      await giveToSandbox(folder);
    }
    await writeFile(join(project, file.path), file.content);
  }
}

/** Starts Node.js, or another program, in the project folder or one below it. */
export function run(dir: string, args: string[], env: Record<string, string | null | undefined>, stdio: StdioOptions, program = process.execPath, folder = ''): ChildProcess {
  const clean = Object.fromEntries(Object.entries({
    PATH: process.env['PATH'], HOME: join(dir, 'home'), TMPDIR: join(dir, 'home'), CI: '1', FORCE_COLOR: '0', LANG: 'C.UTF-8',
    PLAYWRIGHT_BROWSERS_PATH: process.env['PLAYWRIGHT_BROWSERS_PATH'], ...env,
  }).filter((e): e is [string, string] => typeof e[1] === 'string'));
  return spawn(program, args, { cwd: join(dir, 'project', folder), env: clean, stdio, ...USER });
}

/** Ends every process of the sandbox user, including browsers that left their process group. */
export async function killAll(child?: ChildProcess): Promise<void> {
  child?.kill('SIGKILL');
  if (!USER) return;
  for (let round = 0; round < 20; round++) {
    let alive = 0;
    for (const pid of (await readdir('/proc')).filter((n) => /^\d+$/.test(n))) {
      const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
      if (Number(/^Uid:\s+(\d+)/m.exec(status)?.[1]) !== USER.uid || /^State:\s+Z/m.test(status)) continue;
      alive++;
      try { process.kill(Number(pid), 'SIGKILL'); } catch { /* already gone */ }
    }
    if (!alive) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * A file a script claims to have produced. Refuses links and anything outside the job folder, since a script could
 * otherwise have the worker read a file for it. Call only after killAll, so that nothing can change in between.
 */
export function ownFile(dir: string, path: string): string | undefined {
  try {
    const real = realpathSync(path);
    const info = lstatSync(real);
    return real.startsWith(realpathSync(dir) + sep) && info.isFile() && info.nlink === 1 && (!USER || info.uid === USER.uid) ? real : undefined;
  } catch { return undefined; }
}

/** Starts Chromium as the sandbox user and connects to it. */
export async function sandboxBrowser(dir: string): Promise<{ browser: Browser; close: () => Promise<void> }> {
  const child = run(dir, [join(APP, 'dist', 'browser-server.js')], {}, ['ignore', 'pipe', 'pipe']);
  const endpoint = await new Promise<string>((resolve, reject) => {
    let err = '';
    child.stderr!.on('data', (d: Buffer) => { err += d; });
    child.stdout!.once('data', (d: Buffer) => resolve(String(d).trim()));
    child.once('exit', () => reject(new Error(`The browser did not start. ${err.slice(-1500)}`)));
  });
  const browser = await chromium.connect(endpoint);
  return { browser, close: async () => { await browser.close().catch(() => {}); await killAll(child); } };
}

