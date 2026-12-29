import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { connect as open } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import type { AgentEvent, Greeting } from './protocol.ts';

// Real API tests with the Maven of this computer. A small server is the application, and the server that is told about the run.
const CORE = join(import.meta.dirname, '../../rest-framework/core');
const SECRET = 'p@ss "1"';
let dir: string, child: ChildProcess, greeting: Greeting, socket: WebSocket, server: Server, url: string;
const told: { path: string; body: any }[] = [], asked: string[] = [], events: AgentEvent[] = [];
let next = 1;
const call = (action: string, params: unknown = {}): Promise<any> => new Promise((resolve, reject) => {
  const id = next++;
  const hear = (data: WebSocket.RawData) => { const m = JSON.parse(String(data)); if (m.id !== id) return; socket.off('message', hear); if ('error' in m) reject(new Error(m.error)); else resolve(m.result); };
  socket.on('message', hear);
  socket.send(JSON.stringify({ id, action, params }));
});
const until = async <T>(check: () => T | undefined, seconds = 90): Promise<T> => {
  for (let i = 0; i < seconds * 10; i++) { const v = check(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`Timed out. Events: ${JSON.stringify(events).slice(-3000)}`);
};
const FILE = 'api/src/test/java/tests/ShopTest.java';
const java = (more: object = {}) => ({ suite: null, threads: 2, readOnly: false, secrets: { apiKey: 'key-998877' }, ...more });
const environment = () => ({ name: 'Test', baseUrl: url, loginUrl: null, username: 'asha', password: SECRET });
const run = (more: object = {}, files = [FILE]) => ({ serverUrl: url, job: { id: 'job-1', token: 'job-token' }, files, headed: false, trace: 'on', environment: environment(), java: java(more) });
const ended = () => until(() => events.find((e) => e.event === 'finished')) as Promise<{ outcome: string; error?: string }>;
const results = () => events.flatMap((e) => (e.event === 'result' && e.result.status !== 'running' ? [`${e.result.title} ${e.result.status}`] : [])).sort();

before(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'agent java '))); // with a space
  await cp(CORE, join(dir, 'api'), { recursive: true });
  await mkdir(join(dir, 'api/suites'));
  await writeFile(join(dir, FILE), `package tests;

import static org.hamcrest.Matchers.equalTo;

import framework.ApiConfig;
import framework.ApiTest;
import framework.Call;
import framework.Endpoint;
import org.testng.annotations.Test;

public class ShopTest extends ApiTest {
  @Test(description = "shows the item", groups = {"smoke"})
  public void item() { System.out.println("the key is " + ApiConfig.secret("apiKey")); Call.to(Endpoint.get("/item/{id}")).path("id", 7).send().status(200).field("name", equalTo("Lamp")); }
  @Test(description = "has a wrong price", groups = {"regression"})
  public void price() { Call.to(Endpoint.get("/item/{id}")).path("id", 7).send().status(200).field("price", equalTo(1)); }
  @Test(description = "adds an item", groups = {"regression"})
  public void add() { Call.to(Endpoint.post("/item")).body(framework.Payload.empty().set("name", "Cup")).send().status(201); }
}
`);
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c)).on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (!req.url!.startsWith('/api/v1/runner')) {
        asked.push(`${req.method} ${req.url}`);
        res.writeHead(req.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' }).end('{"name":"Lamp","price":20}');
        return;
      }
      told.push({ path: req.url!, body: req.headers['content-type'] === 'application/json' ? JSON.parse(body) : body });
      res.writeHead(req.headers['x-job-token'] === 'job-token' ? 200 : 401, { 'content-type': 'application/json' }).end('{"cancel":false}');
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  child = spawn(process.execPath, [join(import.meta.dirname, '../dist/agent.cjs'), dir], { stdio: ['ignore', 'pipe', 'inherit'] });
  greeting = JSON.parse(String((await once(child.stdout!, 'data'))[0]));
  socket = new WebSocket(`ws://127.0.0.1:${greeting.port}`);
  await once(socket, 'open');
  socket.send(JSON.stringify({ key: greeting.key }));
  await once(socket, 'message');
  socket.on('message', (d) => { const m = JSON.parse(String(d)); if (m.event) events.push(m); });
});
after(async () => { const gone = once(child, 'exit'); socket.close(); await gone; server.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); });

test('finds Java, Maven and the TestNG tests, also without a Playwright project', async () => {
  const tools = await call('environment.check');
  assert.match(tools.java, /^\d+/);
  assert.match(tools.maven, /^\d+\.\d+/);
  const { tests, errors } = await call('tests.discover');
  assert.deepEqual(errors, []);
  assert.deepEqual(tests.filter((t: any) => t.file === FILE).map((t: any) => `${t.engine} ${t.line} ${t.title} ${t.tags}`), ['java 12 shows the item smoke', 'java 14 has a wrong price regression', 'java 16 adds an item regression']);
  assert.ok(tests.some((t: any) => t.title === 'Keyword test'), 'keyword tables are found');
});

test('runs real requests, reports status and time, and masks secrets', async () => {
  await call('run.start', run());
  assert.equal((await ended()).outcome, 'completed');
  assert.deepEqual(results(), ['adds an item passed', 'has a wrong price failed', 'shows the item passed']);
  assert.deepEqual([...asked].sort(), ['GET /item/7', 'GET /item/7', 'POST /item']);
  const shown = events.find((e) => e.event === 'result' && e.result.title === 'shows the item' && e.result.status === 'passed') as any;
  assert.deepEqual([shown.result.calls[0].method, shown.result.calls[0].path, shown.result.calls[0].status], ['GET', '/item/{id}', 200]);
  assert.ok(told.some((t) => /evidence\?resultKey=/.test(t.path)), 'evidence was sent');
  assert.equal(told.at(-1)!.path, '/api/v1/runner/job-1/finish');
  for (const text of [JSON.stringify(told), JSON.stringify(events)]) assert.ok(!text.includes('key-998877') && !text.includes('p@ss'), 'a secret leaked');
  assert.match(JSON.stringify(events), /the key is \*+/);
  for (const f of await readdir(join(dir, 'api/target/allure-results'))) assert.ok(!(await readFile(join(dir, 'api/target/allure-results', f), 'utf8')).includes('p@ss'), f);
});

test('runs one test, one suite, and nothing that changes production', async () => {
  const cases: [object, string[]][] = [[{ only: [{ class: 'tests.ShopTest', title: 'shows the item' }] }, ['shows the item passed']], [{ suite: 'smoke' }, ['shows the item passed']], [{ readOnly: true, only: [{ class: 'tests.ShopTest', title: 'adds an item' }] }, ['adds an item failed']]];
  for (const [more, expected] of cases) {
    events.length = 0;
    asked.length = 0;
    await call('run.start', run(more));
    await ended();
    assert.deepEqual(results(), expected);
  }
  assert.deepEqual(asked, [], 'the request never left this computer');
});

test('says where a file does not compile, and refuses files that are no tests', async () => {
  await assert.rejects(call('run.start', run({}, ['api/../../x.java'])), /outside|ENOENT/);
  const good = await readFile(join(dir, FILE), 'utf8');
  events.length = 0;
  await writeFile(join(dir, FILE), good.replace('status(201);', 'status(201)'));
  await call('run.start', run());
  assert.match((await ended()).error ?? '', /could not be compiled[\s\S]*ShopTest\.java, line 17/);
  await writeFile(join(dir, FILE), good);
});

test('waits for a debugger, and can be stopped', async () => {
  events.length = 0;
  asked.length = 0;
  await call('java.debug', { id: 'debug-1', files: [FILE], java: java({ only: [{ class: 'tests.ShopTest', title: 'shows the item' }] }), environment: environment() });
  const { port } = await until(() => events.find((e) => e.event === 'debugger')) as { port: number };
  const debuggerSocket = open(port, '127.0.0.1');
  debuggerSocket.write('JDWP-Handshake');
  assert.equal(String((await once(debuggerSocket, 'data'))[0]).slice(0, 14), 'JDWP-Handshake', 'the Java program answers a debugger');
  debuggerSocket.on('error', () => {}); // it is ended below
  assert.deepEqual(asked, [], 'nothing runs before the debugger says so');
  assert.equal((await call('run.stop', { jobId: 'debug-1' })).stopping, true);
  await ended();
  debuggerSocket.destroy();
});
