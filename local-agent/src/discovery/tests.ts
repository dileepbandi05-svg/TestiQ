import { existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { finish, start } from '../execution/processes.js';
import type { FoundTest } from '../protocol.js';
import { discoverJava, hasJava } from './java.js';
import { playwrightCli, requireNode } from './tools.js';

interface Spec { title: string; file: string; line: number; tags?: string[] }
interface Suite { title: string; file: string; specs?: Spec[]; suites?: Suite[] }

/** All tests of the folder: those of Playwright and those in Java. */
export async function discover(root: string): Promise<{ tests: FoundTest[]; errors: string[] }> {
  const java = discoverJava(root);
  if (!existsSync(join(root, 'playwright.config.ts')) && hasJava(root)) return { tests: java, errors: [] };
  const { tests, errors } = await playwright(root).catch((e: Error) => { if (java.length) return { tests: [], errors: [e.message] }; throw e; });
  return { tests: [...tests, ...java], errors };
}

/** Asks Playwright itself which tests exist, so generated and nested tests are found too. */
async function playwright(root: string): Promise<{ tests: FoundTest[]; errors: string[] }> {
  const { out, err } = await finish(start(requireNode(), [playwrightCli(root), 'test', '--list', '--reporter=json'], root), undefined, 3);
  const at = out.indexOf('{');
  if (at < 0) return { tests: [], errors: [(err || out).trim().slice(0, 5000) || 'Playwright did not list any tests.'] };
  const report = JSON.parse(out.slice(at)) as { config: { rootDir: string }; suites: Suite[]; errors: { message?: string; stack?: string; location?: { file: string; line: number } }[] };
  const tests = new Map<string, FoundTest>();
  const visit = (suite: Suite, titles: string[], own: string) => {
    for (const s of suite.specs ?? []) {
      // A test of a keyword or feature file is declared in shared code. It belongs to the test file all the same.
      const file = relative(root, resolve(report.config.rootDir, own)).split(sep).join('/');
      const title = [...titles, s.title].join(' › ');
      tests.set(`${file}\n${title}`, { engine: 'playwright', file, line: s.file === own ? s.line : 1, title, tags: s.tags ?? [] }); // once, not once per browser
    }
    for (const inner of suite.suites ?? []) visit(inner, [...titles, inner.title], own);
  };
  for (const file of report.suites) visit(file, [], file.file);
  const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');
  return { tests: [...tests.values()], errors: report.errors.map((e) => plain(e.stack ?? e.message ?? 'Unknown error')).filter((e) => !/No tests found/.test(e)) };
}
