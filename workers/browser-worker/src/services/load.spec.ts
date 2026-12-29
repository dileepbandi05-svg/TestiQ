import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { PNG } from 'pngjs';
import { comparePictures } from '../pictures.js';
import { course, generate, percentile, record, summary, type LoadDefinition, type Second } from './load.js';
import { Variables } from './variables.js';

let active = 0, most = 0, served = 0;
const sockets = new Set<unknown>();
const server = createServer((req, res) => {
  sockets.add(req.socket);
  active++; most = Math.max(most, active);
  const odd = ++served % 2;
  setTimeout(() => { active--; if (req.url === '/bad' && odd) res.statusCode = 503; res.end('ok'); }, req.url === '/slow' ? 5_000 : 20);
});
let baseUrl = '';
before(async () => { await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); }); baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
after(() => { server.closeAllConnections(); server.close(); });

const run = (d: Partial<LoadDefinition>, stop = new AbortController().signal, url = baseUrl) => {
  const job = { environment: { name: 'Test', baseUrl: url, loginUrl: null, username: null, password: null } };
  served = 0; most = 0; sockets.clear();
  return generate(job, { method: 'GET', path: '/', headers: [], auth: 'none', bodyType: 'none', body: '', timeoutMs: 1000, followRedirects: true, verifyCertificate: true, checks: [], users: 5, durationSeconds: 1, rampUpSeconds: 0, pauseMs: 0, ...d },
    new Variables(job), stop, () => {}, async (host) => ({ address: host, family: 4 }));
};

test('as many users as asked for send at the same time, on connections of their own, and every request is counted', async () => {
  const { metrics: m, elapsedMs } = await run({});
  assert.equal(most, 5);
  assert.equal(sockets.size, 5);
  assert.equal(m.requests, served);
  assert.ok(m.requests > 50, `${m.requests} requests`);
  assert.equal(m.failed, 0);
  assert.ok(m.median! >= 19 && m.median! < 200, `median ${m.median}`);
  assert.ok(elapsedMs >= 1000 && elapsedMs < 1700, `${elapsedMs} ms`);
});
test('a pause makes users slower, and they start one after the other', async () => {
  const { metrics } = await run({ users: 2, pauseMs: 400, rampUpSeconds: 0.8 });
  assert.ok(metrics.requests >= 3 && metrics.requests <= 5, `${metrics.requests} requests`);
});
test('refused, failed and unanswered requests count as failed, with their reason', async () => {
  const bad = await run({ path: '/bad', users: 2 });
  assert.ok(bad.metrics.errors! > 30 && bad.metrics.errors! < 70, `${bad.metrics.errors}%`);
  assert.deepEqual([...bad.reasons.keys()], ['status 503']);
  const slow = await run({ path: '/slow', users: 1, timeoutMs: 300 });
  assert.equal(slow.metrics.errors, 100);
  assert.equal(slow.metrics.p95, null);
  assert.deepEqual([...slow.reasons.keys()], ['no answer within 300 ms']);
  const closed = await run({ users: 1 }, undefined, 'http://127.0.0.1:1');
  assert.ok(closed.metrics.requests <= 5, 'does not hammer a server that is away');
  assert.match([...closed.reasons.keys()][0]!, /nothing answers/);
});
test('cancelling ends a load test at once', async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  const from = Date.now();
  await run({ durationSeconds: 60, rampUpSeconds: 30, pauseMs: 5000 }, stop.signal);
  assert.ok(Date.now() - from < 1000);
});
const seconds = (answers: { at: number; ms: number; failed: boolean }[]) => { const all: Second[] = []; for (const a of answers) record(all, a.at, a.ms, a.failed); return all; };
test('percentiles and the course are exact', () => {
  const times = seconds(Array.from({ length: 100 }, (_, i) => ({ at: i * 50, ms: 100 - i, failed: false })));
  assert.deepEqual(summary(times), { average: 50.5, median: 50, p95: 95, p99: 99, max: 100 });
  assert.equal(percentile([], 0.95), null);
  assert.equal(percentile([7], 0.5), 7);
  assert.deepEqual(course(seconds([{ at: 100, ms: 10, failed: false }, { at: 900, ms: 30, failed: true }, { at: 2100, ms: 5, failed: false }]), 3000),
    [{ second: 0, throughput: 2, failed: 1, p95: 30 }, { second: 1, throughput: 0, failed: 0, p95: null }, { second: 2, throughput: 1, failed: 0, p95: 5 }]);
  const long = course(seconds(Array.from({ length: 600 }, (_, i) => ({ at: i * 1000, ms: 1, failed: false }))), 600_000);
  assert.equal(long.length, 60);
  assert.ok(long.every((s) => s.throughput === 1));
});

const picture = (width: number, height: number, mark = 0) => {
  const png = new PNG({ width, height });
  png.data.fill(255);
  for (let i = 0; i < mark; i++) png.data.writeUInt32BE(0x000000ff, i * 4);
  return PNG.sync.write(png);
};
test('pictures: equal, changed and of another size', () => {
  assert.equal(comparePictures(picture(100, 50), picture(100, 50)).pixels, 0);
  const changed = comparePictures(picture(100, 50), picture(100, 50, 500));
  assert.ok(changed.percent > 8 && changed.percent <= 10, `${changed.percent}%`);
  const longer = comparePictures(picture(100, 50), picture(100, 100));
  assert.ok(longer.percent > 49 && longer.percent < 51, `${longer.percent}%`);
  assert.match(longer.resized!, /100 × 100.*100 × 50/);
});
