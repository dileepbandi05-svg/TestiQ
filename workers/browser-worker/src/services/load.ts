import { Agent } from 'node:http';
import { Agent as SecureAgent } from 'node:https';
import type { Job, Metrics, Reporter } from '../api.js';
import { ApiClient, type RequestDefinition } from './api-tests.js';
import type { Check } from './checks.js';
import { eachTest, evaluate, TimeLimit } from './suite.js';
import { resolveTarget, type Address } from './target.js';
import { Variables } from './variables.js';

export interface LoadDefinition extends RequestDefinition { users: number; durationSeconds: number; rampUpSeconds: number; pauseMs: number; checks: Check[] }

const PROGRESS_MS = 5_000;
const POINTS = 60;
/** A server that refuses connections would otherwise be asked thousands of times a second. */
const AFTER_FAILURE_MS = 250;

export async function runLoadTests(job: Job, reporter: Reporter): Promise<void> {
  reporter.log('system', `Running ${job.settings.tests.length} load tests of "${job.settings.collection}" against ${job.environment.name} (${job.environment.baseUrl})`);
  const variables = new Variables(job);
  await eachTest<LoadDefinition>(job, reporter, 'Load', async ({ name, definition: d }, out) => {
    const load = await generate(job, d, variables, reporter.stop.signal, (line) => reporter.log('stdout', `${name}: ${line}`));
    if (reporter.stop.signal.aborted) return;
    const m = out.metrics = load.metrics;
    out.steps.push({ title: `${d.users} ${d.users === 1 ? 'user' : 'users'} sent ${m.requests} requests in ${Math.round(load.elapsedMs / 100) / 10} s, ${m.failed} failed`, durationMs: Math.round(load.elapsedMs) });
    for (const check of d.checks) {
      const { title, error } = evaluate(check, { read: ({ type }) => m[type as 'average'] ?? undefined }, variables);
      out.steps.push({ title, durationMs: 0, ...(error && { error }) });
      if (error) out.errors.push(error);
    }
    const reasons = [...load.reasons].sort((a, b) => b[1] - a[1]);
    if (out.errors.length && reasons.length) out.errors.push(`Failed requests: ${reasons.slice(0, 5).map(([why, n]) => `${n} × ${why}`).join('; ')}`);
    out.files.push({ suffix: '.txt', text: report(d, m, reasons) }, { suffix: '.json', text: JSON.stringify({ request: `${d.method} ${d.path}`, durationSeconds: d.durationSeconds, rampUpSeconds: d.rampUpSeconds, pauseMs: d.pauseMs, ...m, failures: Object.fromEntries(reasons) }, null, 1) });
  });
}

/** Every user sends, waits for the answer, pauses and sends again. A slow server is therefore asked less often, as by real people. */
export async function generate(
  job: Pick<Job, 'environment'>, d: LoadDefinition, variables: Variables, stop: AbortSignal, log: (line: string) => void, resolve: (host: string) => Promise<Address> = resolveTarget,
): Promise<{ metrics: Metrics; elapsedMs: number; reasons: Map<string, number> }> {
  // Looked up once: the time for that belongs to the network of TestiQ, not to the application.
  const known = new Map<string, Promise<Address>>();
  const address = (host: string) => known.get(host) ?? known.set(host, resolve(host)).get(host)!;
  await address(new URL(job.environment.baseUrl).hostname);
  const agents = { http: new Agent({ keepAlive: true }), https: new SecureAgent({ keepAlive: true }) };

  const seconds: Second[] = [];
  const reasons = new Map<string, number>();
  let requests = 0, failed = 0, active = 0;
  const started = performance.now();
  const end = started + d.durationSeconds * 1000;
  const fail = (why: string) => { failed++; reasons.set(why, (reasons.get(why) ?? 0) + 1); };
  const sleep = (ms: number) => new Promise<void>((done) => {
    const over = () => { clearTimeout(timer); stop.removeEventListener('abort', over); done(); };
    const timer = setTimeout(over, ms);
    stop.addEventListener('abort', over, { once: true });
  });

  const user = async (n: number) => {
    // Answers are never shown, so there is nothing to hide. Each user has cookies of their own.
    const client = new ApiClient(job, { hide: () => {}, signal: stop, agents }, address);
    await sleep(d.rampUpSeconds * 1000 * n / d.users);
    active++;
    while (!stop.aborted && performance.now() < end) {
      const from = performance.now();
      let pause = d.pauseMs;
      try {
        const status = Number((await client.send(d, variables)).read({ type: 'status', operator: 'exists' }));
        const now = performance.now();
        requests++;
        if (status >= 400) fail(`status ${status}`);
        record(seconds, now - started, now - from, status >= 400);
      } catch (e) {
        if (stop.aborted) break;
        requests++;
        fail(e instanceof TimeLimit ? `no answer within ${d.timeoutMs} ms` : (e as Error).message.replace(/^\S+ \S+: /, ''));
        pause = Math.max(pause, AFTER_FAILURE_MS);
      }
      if (pause) await sleep(Math.min(pause, Math.max(0, end - performance.now())));
    }
    active--;
  };
  let before = 0;
  const progress = setInterval(() => { log(`${active} users, ${requests} requests, ${Math.round((requests - before) / (PROGRESS_MS / 1000))} per second, ${failed} failed`); before = requests; }, PROGRESS_MS);
  try {
    await Promise.all(Array.from({ length: d.users }, (_, n) => user(n)));
  } finally {
    clearInterval(progress);
    agents.http.destroy();
    agents.https.destroy();
  }
  const elapsedMs = performance.now() - started;
  return { metrics: { requests, failed, ...summary(seconds), errors: requests ? round(failed / requests * 100) : null, throughput: round(requests / (elapsedMs / 1000)), series: course(seconds, elapsedMs), users: d.users }, elapsedMs, reasons };
}

const round = (n: number): number => Math.round(n * 100) / 100;
/** The smallest value that at least `share` of all values do not exceed. */
export const percentile = (sorted: ArrayLike<number>, share: number): number | null => sorted.length ? round(sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)]!) : null;

/** The answers of one second. Only numbers are kept, because a long test has millions of them. */
export interface Second { ms: number[]; failed: number }
export function record(seconds: Second[], at: number, ms: number, failed: boolean): void {
  const n = Math.floor(at / 1000);
  while (seconds.length <= n) seconds.push({ ms: [], failed: 0 });
  seconds[n]!.ms.push(ms);
  if (failed) seconds[n]!.failed++;
}
function sort(seconds: Second[]): Float64Array {
  const all = new Float64Array(seconds.reduce((n, s) => n + s.ms.length, 0));
  let at = 0;
  for (const s of seconds) { all.set(s.ms, at); at += s.ms.length; }
  return all.sort();
}

/** Times of all requests that got an answer, whatever its status. */
export function summary(seconds: Second[]): Pick<Metrics, 'average' | 'median' | 'p95' | 'p99' | 'max'> {
  const sorted = sort(seconds);
  return {
    average: sorted.length ? round(sorted.reduce((sum, t) => sum + t, 0) / sorted.length) : null,
    median: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), p99: percentile(sorted, 0.99), max: percentile(sorted, 1),
  };
}

/** At most 60 points, each over the same number of whole seconds. The last one counts only the time it really covers. */
export function course(all: Second[], elapsedMs: number): NonNullable<Metrics['series']> {
  const width = Math.max(1, Math.ceil(elapsedMs / 1000 / POINTS));
  return Array.from({ length: Math.max(1, Math.ceil(elapsedMs / 1000 / width)) }, (_, i) => {
    const slot = all.slice(i * width, (i + 1) * width);
    const ms = sort(slot);
    const seconds = Math.min(width, elapsedMs / 1000 - i * width);
    return { second: i * width, throughput: round(ms.length / Math.max(seconds, 0.001)), failed: slot.reduce((n, s) => n + s.failed, 0), p95: percentile(ms, 0.95), partial: seconds < width * 0.5 };
  }).filter((s, i) => !s.partial || i === 0).map(({ partial, ...s }) => s);
}

const ms = (n: number | null) => n === null ? 'no answer' : `${n} ms`;
function report(d: LoadDefinition, m: Metrics, reasons: [string, number][]): string {
  return [
    `${d.method} ${d.path}`, `${d.users} users, started within ${d.rampUpSeconds} s, for ${d.durationSeconds} s, pause ${d.pauseMs} ms`, '',
    `Requests         ${m.requests}`, `Failed           ${m.failed} (${m.errors ?? 0}%)`, `Per second       ${m.throughput}`, '',
    `Average          ${ms(m.average)}`, `Median           ${ms(m.median)}`, `95% within       ${ms(m.p95)}`, `99% within       ${ms(m.p99)}`, `Slowest          ${ms(m.max)}`,
    ...(reasons.length ? ['', 'Failed requests', ...reasons.map(([why, n]) => `${String(n).padStart(7)}  ${why}`)] : []), '',
    'Second   Per second   95% within   Failed', ...m.series!.map((s) => `${String(s.second).padStart(6)}   ${String(s.throughput).padStart(10)}   ${ms(s.p95).padStart(10)}   ${String(s.failed).padStart(6)}`), '',
  ].join('\n');
}
