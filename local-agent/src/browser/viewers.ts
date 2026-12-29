import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withoutAnalytics } from '../../../workers/browser-worker/src/redact.js';
import { packageFile, playwrightCli, requireNode } from '../discovery/tools.js';
import { finish, start, stop } from '../execution/processes.js';

type Kind = 'html' | 'allure' | 'api-allure';
const open: Partial<Record<Kind, ChildProcess>> = {};

export function showTrace(root: string, path: string): void {
  // The viewer stays open on its own. Its output is of no interest.
  start(requireNode(), [playwrightCli(root), 'show-trace', path], root, {}, 'ignore').unref();
}

export async function showReport(root: string, kind: Kind): Promise<string> {
  const node = requireNode();
  let args: string[];
  if (kind === 'html') {
    if (!existsSync(join(root, 'playwright-report', 'index.html'))) throw new Error('There is no report yet. Run tests on this computer first.');
    args = [playwrightCli(root), 'show-report', 'playwright-report', '--port=0'];
  } else {
    const cli = packageFile(root, 'allure', 'cli.js');
    const api = kind === 'api-allure';
    if (!cli || !api && !packageFile(root, 'allure-playwright', 'package.json')) throw new Error(`Allure is not installed in this test project. Run "npm install -D allure${api ? '' : ' allure-playwright'}" in it${api ? '' : ', then run the tests again'}.`);
    const [results, report] = api ? [join('api', 'target', 'allure-results'), join('api', 'target', 'allure-report')] : ['allure-results', 'allure-report'];
    if (!existsSync(join(root, results))) throw new Error('There are no Allure results yet. Run tests on this computer first.');
    const made = await finish(start(node, [cli, 'generate', results, '--output', report], root), undefined, 5);
    if (made.code) throw new Error(`Allure could not create the report. ${(made.err || made.out).slice(-1000)}`);
    for (const e of await readdir(join(root, report), { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith('.html')) continue;
      const path = join(e.parentPath, e.name);
      await writeFile(path, withoutAnalytics(await readFile(path, 'utf8')));
    }
    args = [cli, 'open', report];
  }
  if (open[kind]) stop(open[kind]);
  const child = open[kind] = start(node, args, root);
  return new Promise((resolve, reject) => {
    let text = '';
    const seen = (d: Buffer) => { text += d; const url = /https?:\/\/(?:localhost|127\.0\.0\.1):\d+/.exec(text)?.[0]; if (url) resolve(url); };
    child.stdout?.on('data', seen);
    child.stderr?.on('data', seen);
    child.once('exit', () => reject(new Error(`The report could not be opened. ${text.slice(-1000)}`)));
  });
}
