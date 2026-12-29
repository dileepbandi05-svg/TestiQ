import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Job, Metrics, Reporter, Result } from '../api.js';
import { describe, meets, show, type Check } from './checks.js';
import { Variables } from './variables.js';

export interface Definition { checks: Check[]; extract: { name: string; from: string; path: string }[]; timeoutMs: number }
/** What a request or query brought back. */
export interface Answer {
  /** One line for the log and the steps. */
  title: string; durationMs: number;
  /** Text that is kept as evidence. */
  evidence: string;
  /** The value a check looks at. `every` gives a list with one value for each row. */
  read: (check: Pick<Check, 'type' | 'target' | 'operator' | 'value'>) => unknown;
}
export class TimeLimit extends Error {}
/** Names of values that should not be readable in logs, although a test received them. */
const PRIVATE = /token|secret|passw|pwd|key|session|auth|jwt|cookie|otp/i;

/** What a test has done so far. It counts also when the test ends with an exception. */
export interface Outcome { steps: NonNullable<Result['steps']>; errors: string[]; files: { suffix: string; text?: string; data?: Buffer }[]; metrics?: Metrics }

/** Runs the tests of a job in order and reports each with its evidence. A failed test does not stop the ones after it. */
export async function eachTest<D>(job: Job, reporter: Reporter, label: string, perform: (test: { id: string; name: string; definition: D }, out: Outcome) => Promise<void>): Promise<void> {
  const tests = job.settings.tests as { id: string; name: string; definition: D }[];
  const folder = await mkdtemp(join(tmpdir(), 'tests-'));
  let failed = 0;
  try {
    for (const [index, test] of tests.entries()) {
      if (reporter.stop.signal.aborted) return;
      const result: Result = { key: test.id, filePath: job.settings.collection.slice(0, 200), title: test.name, browser: label, status: 'running', attempts: 1, durationMs: 0 };
      reporter.result(result);
      const started = Date.now();
      const out: Outcome = { steps: [], errors: [], files: [] };
      let status: Result['status'] = 'passed';
      try {
        await perform(test, out);
      } catch (e) {
        if (reporter.stop.signal.aborted) return;
        if (e instanceof TimeLimit) status = 'timed_out';
        out.errors.push(e instanceof Error ? e.message : String(e));
        // A test that names its own steps has already said which one failed.
        if (!out.steps.at(-1)?.error) out.steps.push({ title: out.steps.length ? 'Check the answer' : 'Get an answer', durationMs: Date.now() - started, error: out.errors.at(-1)! });
        reporter.log('stderr', `${test.name}: ${out.errors.at(-1)}`);
      }
      if (reporter.stop.signal.aborted) return;
      if (out.errors.length && status === 'passed') status = 'failed';
      if (status !== 'passed') failed++;
      reporter.result({ ...result, status, durationMs: Date.now() - started, errorMessage: out.errors.join('\n'), steps: out.steps.slice(0, 500), ...(out.metrics && { metrics: out.metrics }) });
      reporter.log('stdout', `${status === 'passed' ? 'PASSED' : 'FAILED'} ${test.name}`);
      for (const { suffix, text, data } of out.files) {
        const file = join(folder, `${index}${suffix}`);
        await writeFile(file, data ?? maskFields(reporter.redact(text ?? '')));
        await reporter.evidence(file, `${String(index + 1).padStart(2, '0')}-${test.name.replace(/[^\w-]+/g, '-').slice(0, 80)}${suffix}`, test.id);
        await rm(file);
      }
    }
    if (reporter.stop.signal.aborted) return;
    reporter.log('system', `${tests.length - failed} passed, ${failed} failed`);
    await reporter.finish({ outcome: 'completed' });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Runs tests that get one answer, check it and may keep values for the tests after them. */
export function runSuite<D extends Definition>(job: Job, reporter: Reporter, label: string, execute: (definition: D, variables: Variables) => Promise<Answer>): Promise<void> {
  const variables = new Variables(job);
  return eachTest<D>(job, reporter, label, async ({ name: test, definition }, out) => {
    const answer = await execute(definition, variables);
    out.steps.push({ title: answer.title, durationMs: answer.durationMs });
    // Kept values are hidden before anything about this answer is sent.
    const kept = definition.extract.map((e) => ({ ...e, value: readKept(answer, e) }));
    for (const k of kept) if (k.value !== undefined && PRIVATE.test(k.name)) reporter.hide(k.value);
    out.files.push({ suffix: '.txt', text: answer.evidence });
    reporter.log('stdout', `${test}: ${answer.title}`);
    for (const check of definition.checks) {
      const { title, error } = evaluate(check, answer, variables);
      out.steps.push({ title, durationMs: 0, ...(error && { error }) });
      if (error) out.errors.push(error);
    }
    for (const { name, path, value } of kept) {
      if (value === undefined) { out.errors.push(`{{${name}}} could not be kept, because ${path} has no value.`); out.steps.push({ title: `Keep ${path} as {{${name}}}`, durationMs: 0, error: 'No value' }); continue; }
      variables.set(name, value);
      out.steps.push({ title: `Keep ${path} as {{${name}}}`, durationMs: 0 });
    }
  });
}

function readKept(answer: Answer, e: { from: string; path: string }): string | undefined {
  try {
    const value = answer.read({ type: e.from === 'column' ? 'value' : e.from, target: e.path, operator: 'exists' });
    return value === undefined || value === null ? undefined : typeof value === 'string' ? value : JSON.stringify(value);
  } catch { return undefined; }
}

export function evaluate(check: Check, answer: Pick<Answer, 'read'>, variables: Variables): { title: string; error?: string } {
  let title = describe(check, check.value ?? '');
  try {
    const expected = variables.fill(check.value ?? '');
    const actual = answer.read({ ...check, value: expected });
    title = describe(check, expected);
    if (check.type === 'every') {
      const all = actual as unknown[];
      if (!all.length) return { title, error: `${title}: the query returned no rows, so nothing was checked.` };
      const wrong = all.findIndex((v) => !meets(check.operator, v, expected));
      return wrong < 0 ? { title } : { title, error: `${title}: row ${wrong + 1} has ${show(all[wrong])}.` };
    }
    return meets(check.operator, actual, expected) ? { title } : { title, error: `${title}: it was ${show(actual)}.` };
  } catch (e) {
    return { title, error: `${title}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Hides tokens and passwords in JSON that no test kept. */
export const maskFields = (text: string): string =>
  text.replace(/("(?:[\w-]*(?:token|secret|password|passwd|api_?key|authorization)[\w-]*)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi, '$1"********"');
