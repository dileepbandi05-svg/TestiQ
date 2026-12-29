import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import type { AgentEvent, Greeting } from './protocol.ts';

// Starts the built agent with a real test project. A small server stands in for TEST IQ and records what it is told.
const SECRET = 'p@ss "1"';
let dir: string, child: ChildProcess, greeting: Greeting, socket: WebSocket, api: Server, serverUrl: string;
const told: { path: string; body: any }[] = [];
let cancel = false;
const events: AgentEvent[] = [];
let next = 1;
const call = (action: string, params: unknown = {}): Promise<any> => new Promise((resolve, reject) => {
  const id = next++;
  const hear = (data: WebSocket.RawData) => {
    const m = JSON.parse(String(data));
    if (m.id !== id) return;
    socket.off('message', hear);
    if ('error' in m) reject(new Error(m.error)); else resolve(m.result);
  };
  socket.on('message', hear);
  socket.send(JSON.stringify({ id, action, params }));
});
const until = async <T>(check: () => T | undefined, seconds = 30): Promise<T> => {
  for (let i = 0; i < seconds * 10; i++) { const v = check(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`Timed out. Events: ${JSON.stringify(events).slice(-1500)}`);
};
const run = (files: string[], more: object = {}) => ({
  serverUrl, job: { id: 'job-1', token: 'job-token' }, files, headed: false, trace: 'on', environment: { name: 'Test', baseUrl: 'http://shop.test', loginUrl: null, username: 'asha', password: SECRET }, ...more,
});

before(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'agent test '))); // with a space, as on many computers
  await mkdir(join(dir, 'tests'));
  await writeFile(join(dir, 'tests/shared.ts'), `import { test } from '@playwright/test';\n\nexport const make = (title: string) => test(title, () => {});\n`);
  await writeFile(join(dir, 'tests/table.spec.ts'), `import { make } from './shared';\nmake('from a table');\n`);
  await symlink(join(import.meta.dirname, '../node_modules'), join(dir, 'node_modules'), 'junction'); // the only link that Windows allows everyone
  await writeFile(join(dir, 'package.json'), '{"private":true}');
  await writeFile(join(dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: '.', projects: [{ name: 'chromium' }, { name: 'firefox' }] });\n`);
  await writeFile(join(dir, 'tests/shop.spec.ts'), `import { expect, test } from '@playwright/test';
test.describe('cart', () => {
  test('adds', { tag: '@smoke' }, () => { console.log('password is ' + process.env.QORVEX_PASSWORD); expect(process.env.QORVEX_BASE_URL).toBe('http://shop.test'); });
  test('removes', () => { expect(1).toBe(2); });
});
`);
  await writeFile(join(dir, 'tests/slow.spec.ts'), `import { test } from '@playwright/test';\ntest('waits', () => new Promise(() => {}));\n`);
  api = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c)).on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      told.push({ path: req.url!, body: req.headers['content-type'] === 'application/json' ? JSON.parse(Buffer.concat(chunks).toString()) : body });
      res.writeHead(req.headers['x-job-token'] === 'job-token' ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify({ cancel }));
    });
  }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  serverUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
  child = spawn(process.execPath, [join(import.meta.dirname, '../dist/agent.cjs'), dir], { stdio: ['ignore', 'pipe', 'inherit'] });
  greeting = JSON.parse(String((await once(child.stdout!, 'data'))[0]));
});
after(async () => { socket?.close(); child.kill(); api.close(); await rm(dir, { recursive: true, force: true }); });

const connect = async (key: string, options: object = {}): Promise<{ socket: WebSocket; code?: number }> => {
  const s = new WebSocket(`ws://127.0.0.1:${greeting.port}`, options);
  return new Promise((resolve) => {
    s.on('open', () => s.send(JSON.stringify({ key })));
    s.once('message', () => resolve({ socket: s }));
    s.on('close', (code) => resolve({ socket: s, code }));
    s.on('error', () => resolve({ socket: s, code: 401 }));
  });
};

test('only the editor with the key can connect, and never a web page', async () => {
  assert.equal((await connect('wrong')).code, 4003);
  assert.equal((await connect(greeting.key, { origin: 'http://evil.test' })).code, 401);
  assert.equal((await connect(greeting.key, { headers: { host: 'evil.test' } })).code, 401);
  const paired = await connect(greeting.key);
  assert.equal(paired.code, undefined);
  socket = paired.socket;
  socket.on('message', (d) => { const m = JSON.parse(String(d)); if (m.event) events.push(m); });
  assert.equal((await connect(greeting.key)).code, 4003, 'a second editor');
});

test('there is no action for commands or files outside of the project', async () => {
  await assert.rejects(call('shell.run', { command: 'id' }), /no action/);
  await assert.rejects(call('constructor'), /no action/);
  await assert.rejects(call('browsers.install', { browsers: ['--help'] }), /Unknown browser/);
  await assert.rejects(call('trace.show', { path: process.execPath }), /outside/);
  await assert.rejects(call('run.start', run(['../../etc/passwd'])), /outside|ENOENT/);
  await assert.rejects(call('record.start', { url: 'http://other.test/', environment: run([]).environment }), /inside the selected environment/);
});

test('finds the tools and the tests, each test once', async () => {
  const tools = await call('environment.check');
  assert.equal(tools.playwright, '1.66.1');
  assert.match(tools.node, /^v\d+/);
  const { tests, errors } = await call('tests.discover');
  assert.deepEqual(errors, []);
  assert.deepEqual(tests.map((t: any) => `${t.file}:${t.line} ${t.title} ${t.tags}`), ['tests/shop.spec.ts:3 cart › adds smoke', 'tests/shop.spec.ts:4 cart › removes ', 'tests/slow.spec.ts:2 waits ', 'tests/table.spec.ts:1 from a table '], 'a test from shared code belongs to its test file');
});

test('runs tests, streams results, masks the password and lets the server decide', async () => {
  await call('run.start', run(['tests/shop.spec.ts'], { browsers: ['chromium'] }));
  await assert.rejects(call('run.start', run(['tests/shop.spec.ts'])), /already running/);
  const end = await until(() => events.find((e) => e.event === 'finished'));
  assert.equal((end as { outcome: string }).outcome, 'completed');
  const final = events.flatMap((e) => (e.event === 'result' && e.result.status !== 'running' ? [`${e.result.title} ${e.result.browser} ${e.result.status}`] : []));
  assert.deepEqual(final, ['cart › adds chromium passed', 'cart › removes chromium failed']);
  assert.match(JSON.stringify(events), /password is \*{8}/);
  const sent = JSON.stringify(told);
  assert.match(sent, /password is \*{8}/);
  for (const text of [sent, JSON.stringify(events)]) assert.ok(!text.includes('p@ss'), 'the password leaked');
  assert.equal(told.at(-1)!.path, '/api/v1/runner/job-1/finish');
  assert.ok(told.some((t) => /evidence\?resultKey=/.test(t.path)), 'evidence was sent');
  assert.match(await readFile(join(dir, 'playwright-report/index.html'), 'utf8'), /Playwright/);
});

test('shows the HTML report, and says what is missing for Allure', async () => {
  const { url } = await call('report.show', { kind: 'html' });
  assert.match(await (await fetch(url)).text(), /Playwright Test Report/);
  await assert.rejects(call('report.show', { kind: 'allure' }), /Allure is not installed/);
});

test('runs one test by title', async () => {
  events.length = 0;
  await call('run.start', run(['tests/shop.spec.ts'], { browsers: ['chromium'], titles: ['cart › adds'] }));
  await until(() => events.find((e) => e.event === 'finished'));
  assert.deepEqual([...new Set(events.flatMap((e) => (e.event === 'result' ? [e.result.title] : [])))], ['cart › adds']);
});

test('stops when the editor or the server asks', async () => {
  for (const ask of [() => call('run.stop', { jobId: 'job-1' }), async () => { cancel = true; }]) {
    events.length = 0;
    told.length = 0;
    await call('run.start', run(['tests/slow.spec.ts'], { browsers: ['chromium'] }));
    await until(() => events.find((e) => e.event === 'result'));
    await ask();
    assert.equal((await until(() => events.find((e) => e.event === 'finished')) as { outcome: string }).outcome, 'cancelled');
    assert.equal(told.at(-1)!.body.outcome, 'cancelled');
    cancel = false;
  }
});

test('ends when the editor is gone', async () => {
  const ended = once(child, 'exit');
  socket.close();
  assert.equal((await ended)[0], 0);
});
