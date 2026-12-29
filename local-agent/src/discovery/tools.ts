import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { finish, start } from '../execution/processes.js';
import { checkJava } from './java.js';
import type { Browser, Tools } from '../protocol.js';

export const VERSION = '0.5.0';
const WINDOWS = process.platform === 'win32';

/** Node.js as installed on this computer. Tests run with it, not with the editor's built-in one. */
export function nodePath(): string | undefined {
  for (const dir of (process.env['PATH'] ?? '').split(delimiter)) {
    const file = join(dir, WINDOWS ? 'node.exe' : 'node');
    if (dir && existsSync(file)) return file;
  }
  return undefined;
}
export function requireNode(): string {
  const node = nodePath();
  if (!node) throw new Error('Node.js was not found. Install Node.js 20 or newer from nodejs.org, then restart the editor.');
  return node;
}

/** npm's own script, so that it can be started without a shell on Windows too. */
export function npmCli(): string | undefined {
  const node = nodePath();
  if (!node) return undefined;
  return [join(dirname(node), 'node_modules/npm/bin/npm-cli.js'), join(dirname(node), '../lib/node_modules/npm/bin/npm-cli.js'), join(dirname(node), '../share/nodejs/npm/bin/npm-cli.js')].find(existsSync);
}

/** A script inside a package of the test project. */
export function packageFile(root: string, name: string, file: string): string | undefined {
  for (let dir = root; ; dir = dirname(dir)) {
    const path = join(dir, 'node_modules', ...name.split('/'), file);
    if (existsSync(path)) return path;
    if (dirname(dir) === dir) return undefined;
  }
}
export function playwrightCli(root: string): string {
  const cli = packageFile(root, '@playwright/test', 'cli.js');
  if (!cli) throw new Error('Playwright is not installed in this test project. Run "TEST IQ: Set Up Playwright Project".');
  return cli;
}

export async function checkEnvironment(root: string): Promise<Tools> {
  const node = nodePath();
  const manifest = packageFile(root, '@playwright/test', 'package.json');
  const none: Record<Browser, boolean> = { chromium: false, firefox: false, webkit: false };
  const version = node ? (await finish(start(node, ['--version'], root), undefined, 1)).out.trim() : null;
  const browsers = node && manifest
    ? JSON.parse((await finish(start(node, ['-e', `const p = require(process.argv[1]), { existsSync } = require('fs');
        console.log(JSON.stringify(Object.fromEntries(['chromium', 'firefox', 'webkit'].map((b) => [b, existsSync(p[b].executablePath())]))))`, dirname(manifest)], root), undefined, 1)).out || 'null') as typeof none | null
    : null;
  return {
    ...await checkJava(root), agent: VERSION, platform: `${process.platform} ${process.arch}`, node: version, npm: !!npmCli(),
    playwright: manifest ? (createRequire(manifest)(manifest) as { version: string }).version : null, browsers: browsers ?? none, allure: !!packageFile(root, 'allure-playwright', 'package.json') && !!packageFile(root, 'allure', 'cli.js'),
  };
}
