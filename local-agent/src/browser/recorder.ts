import type { ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { portable } from '../../../workers/browser-worker/src/recording.js';
import { playwrightCli, requireNode } from '../discovery/tools.js';
import { finish, start, stop } from '../execution/processes.js';
import type { RunEnvironment } from '../protocol.js';

let recorder: ChildProcess | undefined;

/** Playwright's own recorder (codegen). Its code is cleaned of addresses and credentials before anyone sees it. */
export async function record(root: string, url: string, environment: RunEnvironment): Promise<{ code: string }> {
  if (recorder) throw new Error('A recording is already open.');
  if (new URL(url).origin !== new URL(environment.baseUrl).origin) throw new Error('Recording starts inside the selected environment.');
  const dir = await mkdtemp(join(tmpdir(), 'qorvex-'));
  const file = join(dir, 'recording.ts');
  try {
    recorder = start(requireNode(), [playwrightCli(root), 'codegen', '--target=playwright-test', `--output=${file}`, url], root);
    const { code, err } = await finish(recorder, undefined, 120);
    const recorded = await readFile(file, 'utf8').catch(() => '');
    if (!recorded) throw new Error(code ? `The recorder could not start. ${err.trim().slice(-1000)}` : 'Nothing was recorded.');
    return { code: cleanRecording(recorded, environment) };
  } finally {
    recorder = undefined;
    await rm(dir, { recursive: true, force: true });
  }
}
export function stopRecording(): boolean {
  if (!recorder) return false;
  stop(recorder);
  return true;
}

export function cleanRecording(code: string, environment: Pick<RunEnvironment, 'baseUrl' | 'username' | 'password'>): string {
  return code.split('\n').map((line) => portable(line, environment, /\.fill\(/.test(line) && /pass(word|wort|code|phrase)|contraseña|mot de passe/i.test(line.slice(0, line.lastIndexOf('.fill('))))).join('\n');
}
