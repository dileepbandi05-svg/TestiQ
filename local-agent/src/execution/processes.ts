import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { once } from 'node:events';

const WINDOWS = process.platform === 'win32';
const running = new Set<ChildProcess>();

/** Starts a program in its own process group, without a shell. */
export function start(command: string, args: string[], cwd: string, env: Record<string, string | undefined> = {}, stdio: StdioOptions = ['ignore', 'pipe', 'pipe']): ChildProcess {
  const merged: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0', ...env };
  // Set when the editor runs this agent with its own Node.js. Test processes must not inherit it.
  delete merged['ELECTRON_RUN_AS_NODE'];
  const child = spawn(command, args, { cwd, env: merged, stdio, detached: !WINDOWS, windowsHide: true });
  running.add(child);
  child.once('exit', () => running.delete(child));
  child.once('error', () => running.delete(child));
  return child;
}

/** Ends a program with everything it started, e.g. browsers. */
export function stop(child: ChildProcess): void {
  if (!child.pid) return;
  if (WINDOWS) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
}
export function stopAll(): void { for (const child of running) stop(child); }
export const busy = (): boolean => running.size > 0;

/** Runs a program to its end and returns its output. */
export async function finish(child: ChildProcess, onLine?: (text: string) => void, minutes = 15): Promise<{ code: number | null; out: string; err: string }> {
  let out = '';
  let err = '';
  child.stdout?.on('data', (d: Buffer) => { out += d; onLine?.(String(d)); });
  child.stderr?.on('data', (d: Buffer) => { err += d; onLine?.(String(d)); });
  const timer = setTimeout(() => stop(child), minutes * 60_000);
  try {
    const [code] = await once(child, 'close') as [number | null]; // rejects when the program cannot start
    return { code, out, err };
  } finally { clearTimeout(timer); }
}
