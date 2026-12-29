import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { addressOf, ApiClient, type ApiDefinition } from './api-tests.js';
import { meets, readPath } from './checks.js';
import { requireReading } from './database-tests.js';
import { evaluate, maskFields } from './suite.js';
import { isBlocked, resolveTarget } from './target.js';
import { bind, Variables } from './variables.js';

type Seen = { method: string; url: string; headers: IncomingMessage['headers']; body: string };
const seen: Seen[] = [];
const open = (respond: (req: Seen, res: ServerResponse) => void) => createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const it = { method: req.method!, url: req.url!, headers: req.headers, body };
  seen.push(it);
  respond(it, res);
});
const other = open((_, res) => res.end('other'));
const site = open((req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/api/login') { res.setHeader('set-cookie', ['sid=abcdefgh1234; HttpOnly', 'old=1; Max-Age=0']); return void res.end(JSON.stringify({ token: 'tok-123', user: { id: 7 } })); }
  if (path === '/api/away') { res.statusCode = 302; res.setHeader('location', `http://127.0.0.1:${(other.address() as AddressInfo).port}/`); return void res.end(); }
  if (path === '/api/away-307') { res.statusCode = 307; res.setHeader('location', `http://127.0.0.1:${(other.address() as AddressInfo).port}/`); return void res.end(); }
  if (path === '/api/loop') { res.statusCode = 302; res.setHeader('location', '/api/loop'); return void res.end(); }
  if (path === '/api/slow') return; // never answers
  if (path === '/api/big') return void res.end(Buffer.alloc(5_000_001, 65));
  res.setHeader('x-kind', 'list');
  res.end(JSON.stringify({ items: [{ name: 'Asha', active: true }, { name: 'Bala', active: false }], total: 2, none: null }));
});
let base = '';
before(async () => {
  await Promise.all([site, other].map((s) => new Promise<void>((r) => { s.listen(0, '127.0.0.1', r); })));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}/api/`;
});
after(() => { for (const s of [site, other]) { s.closeAllConnections(); s.close(); } });

const environment = () => ({ name: 'Test', baseUrl: base, loginUrl: null, username: 'user', password: 'pa ss&1' });
const hidden: string[] = [];
const client = () => new ApiClient({ environment: environment() }, { hide: (s) => hidden.push(s), signal: new AbortController().signal }, async (host) => ({ address: host, family: 4 }));
const variables = () => new Variables({ environment: environment(), secrets: { apiKey: 'k"1' } });
const define = (d: Partial<ApiDefinition>): ApiDefinition => ({
  method: 'GET', path: '/items', headers: [], auth: 'none', bodyType: 'none', body: '', timeoutMs: 3000, followRedirects: true, verifyCertificate: true, checks: [], extract: [], ...d,
});

test('a request reaches the environment, with the variables encoded for their place', async () => {
  await client().send(define({
    method: 'POST', path: '/items?q={{password}}', auth: 'basic', headers: [{ name: 'X-Key', value: '{{apiKey}}' }], bodyType: 'json', body: '{"key": "{{ apiKey }}"}',
  }), variables());
  const it = seen.at(-1)!;
  assert.equal(it.url, '/api/items?q=pa%20ss%261');
  assert.equal(it.headers['x-key'], 'k"1');
  assert.equal(it.headers.authorization, `Basic ${Buffer.from('user:pa ss&1').toString('base64')}`);
  assert.deepEqual(JSON.parse(it.body), { key: 'k"1' });
  assert.ok(hidden.includes(Buffer.from('user:pa ss&1').toString('base64')));
});

test('checks see status, headers, JSON and body, and a wrong value fails with what was there', async () => {
  const answer = await client().send(define({}), variables());
  const check = (type: string, operator: string, target?: string, value?: string) => evaluate({ type, operator, target, value }, answer, variables()).error;
  for (const ok of [
    check('status', 'equals', undefined, '200'), check('header', 'equals', 'X-Kind', 'list'), check('json', 'equals', 'items[1].name', 'Bala'), check('json', 'equals', '$.items.length', '2'),
    check('json', 'equals', 'items[0].active', 'true'), check('json', 'not_exists', 'none'), check('json', 'greater', 'total', '1'), check('body', 'contains', undefined, 'Asha'), check('body', 'matches', undefined, 'B[a-z]+a'),
  ]) assert.equal(ok, undefined);
  assert.match(check('status', 'equals', undefined, '201')!, /it was 200/);
  // A mistyped name must not make a negative check pass.
  assert.match(check('json', 'not_equals', 'item.name', 'x')!, /it was nothing/);
  assert.match(check('body', 'equals', undefined, '{{missing}}')!, /\{\{missing\}\} has no value/);
});

test('cookies stay for the next test, are hidden, and expired ones go', async () => {
  const c = client();
  await c.send(define({ path: '/login' }), variables());
  await c.send(define({}), variables());
  assert.equal(seen.at(-1)!.headers.cookie, 'sid=abcdefgh1234');
  assert.ok(hidden.includes('abcdefgh1234'));
});

test('a redirect to another server carries no sign-in, and never the data', async () => {
  const headers = [{ name: 'Authorization', value: 'Bearer x' }];
  await client().send(define({ path: '/away', headers }), variables());
  assert.equal(seen.at(-1)!.headers.host, `127.0.0.1:${(other.address() as AddressInfo).port}`);
  assert.equal(seen.at(-1)!.headers.authorization, undefined);
  await assert.rejects(client().send(define({ method: 'POST', path: '/away-307', headers, bodyType: 'text', body: 'data' }), variables()), /another server/);
  const stay = await client().send(define({ path: '/away', followRedirects: false }), variables());
  assert.equal(stay.read({ type: 'status', operator: 'equals' }), 302);
});

test('endless, slow and huge answers end', async () => {
  await assert.rejects(client().send(define({ path: '/loop' }), variables()), /more than 10 times/);
  await assert.rejects(client().send(define({ path: '/slow', timeoutMs: 150 }), variables()), /no complete answer within 150 ms/);
  await assert.rejects(client().send(define({ path: '/big' }), variables()), /larger than 5 MB/);
});

test('a path stays on the server of the environment', () => {
  assert.equal(addressOf('https://shop.test/api/v1/', '/users?a=1').href, 'https://shop.test/api/v1/users?a=1');
  assert.equal(addressOf('https://shop.test', '/@evil.test/').origin, 'https://shop.test');
});

test('the worker, link-local addresses and TestiQ itself are refused in every spelling', async () => {
  for (const a of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '169.254.169.254', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1']) assert.equal(isBlocked(a), true, a);
  for (const a of ['10.0.0.5', '192.168.1.10', '8.8.8.8', '2001:db8::1', '::ffff:10.0.0.5']) assert.equal(isBlocked(a), false, a);
  await assert.rejects(resolveTarget('localhost', []), /host\.docker\.internal/);
  await assert.rejects(resolveTarget('10.1.2.3', ['10.1.2.3']), /part of TestiQ/);
  assert.deepEqual(await resolveTarget('10.1.2.3', []), { address: '10.1.2.3', family: 4 });
});

test('values reach a query as parameters only', () => {
  const v = variables();
  v.set('id', "1'; DROP TABLE x; --");
  assert.deepEqual(bind(`SELECT '-- {', "a""b" FROM t WHERE id = {{id}} AND k = {{apiKey}} -- {{unknown}}`, v, (n) => `$${n}`), {
    text: `SELECT '-- {', "a""b" FROM t WHERE id = $1 AND k = $2 -- {{unknown}}`, values: ["1'; DROP TABLE x; --", 'k"1'],
  });
  assert.throws(() => bind(`SELECT 1 WHERE a = '{{id}}'`, v, () => '?'), /without quotes/);
});

test('MySQL statements that do more than read are refused', () => {
  for (const sql of ['SELECT 1', 'with a as (select 1) select * from a', '(SELECT 1) UNION (SELECT 2)', 'SHOW TABLES', "SELECT 'into outfile'", '-- note\nSELECT 1']) assert.doesNotThrow(() => requireReading(sql), sql);
  for (const sql of ['DELETE FROM t', 'COMMIT', 'SET @a = 1', "SELECT 1 INTO OUTFILE '/tmp/x'", '/*!50000 DROP */ SELECT 1', 'CALL p()', '/* SELECT */ DROP TABLE t']) assert.throws(() => requireReading(sql), sql);
});

test('paths, comparisons and slow expressions', () => {
  assert.equal(readPath({ 'a b': [{ c: 1 }] }, `$['a b'][0].c`), 1);
  assert.equal(readPath({}, 'constructor.name'), undefined);
  assert.throws(() => readPath({}, 'a[b'), /not a valid path/);
  assert.equal(meets('equals', 5, '5.0'), true);
  assert.equal(meets('equals', '05', '5'), false);
  assert.equal(meets('greater', 'abc', '1'), false);
  assert.throws(() => meets('matches', `${'a'.repeat(40)}!`, '^(a+)+$'), /longer than a second/);
});

test('a check of every row needs rows', () => {
  const rows = (list: unknown[]) => ({ read: () => list });
  const check = { type: 'every', operator: 'equals', target: 'state', value: 'ok' };
  assert.equal(evaluate(check, rows(['ok', 'ok']), variables()).error, undefined);
  assert.match(evaluate(check, rows(['ok', null]), variables()).error!, /row 2 has null/);
  assert.match(evaluate(check, rows([]), variables()).error!, /nothing was checked/);
});

test('tokens in answers are masked in the evidence', () => {
  assert.equal(maskFields('{"access_token": "a\\"b", "name": "x", "refreshToken":"c"}'), '{"access_token": "********", "name": "x", "refreshToken":"********"}');
});
