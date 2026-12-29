import { runInNewContext } from 'node:vm';

export interface Check { type: string; operator: string; target?: string; value?: string }

const WORDS: Record<string, string> = {
  equals: 'equals', not_equals: 'does not equal', contains: 'contains', not_contains: 'does not contain', matches: 'matches',
  greater: 'is greater than', less: 'is less than', exists: 'has a value', not_exists: 'has no value',
};
const NAMES: Record<string, (target: string) => string> = {
  status: () => 'Status', time: () => 'Time in ms', body: () => 'Body', rows: () => 'Number of rows',
  average: () => 'Average time in ms', median: () => 'Median time in ms', p95: () => '95% of answers in ms', p99: () => '99% of answers in ms', max: () => 'Slowest answer in ms',
  errors: () => 'Failed requests in %', throughput: () => 'Requests per second',
  header: (t) => `Header ${t}`, json: (t) => `JSON ${t}`, value: (t) => `${t} in the first row`, every: (t) => `${t} in every row`,
};

const isMissing = (value: unknown): boolean => value === undefined || value === null;
export function show(value: unknown): string {
  const text = value === undefined ? 'nothing' : typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}
const asText = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value) ?? '';
const asNumber = (value: unknown): number => typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;

export const describe = (c: Check, expected: string): string =>
  `${NAMES[c.type]?.(c.target ?? '') ?? c.type} ${WORDS[c.operator] ?? c.operator}${['exists', 'not_exists'].includes(c.operator) ? '' : ` ${show(expected)}`}`;

/** Whether one value meets the check. A missing value meets only "has no value", so that a mistyped name never passes. */
export function meets(operator: string, actual: unknown, expected: string): boolean {
  if (operator === 'exists') return !isMissing(actual);
  if (operator === 'not_exists') return isMissing(actual);
  if (isMissing(actual)) return false;
  const text = asText(actual);
  const equal = (): boolean => text === expected || (typeof actual === 'number' && expected.trim() !== '' && actual === Number(expected));
  const has = (): boolean => Array.isArray(actual) ? actual.some((v) => meets('equals', v, expected)) : text.includes(expected);
  switch (operator) {
    case 'equals': return equal();
    case 'not_equals': return !equal();
    case 'contains': return has();
    case 'not_contains': return !has();
    case 'matches': return matches(text, expected);
    case 'greater': return asNumber(actual) > asNumber(expected);
    case 'less': return asNumber(actual) < asNumber(expected);
    default: throw new Error(`Unknown comparison ${operator}.`);
  }
}

/** Some expressions take practically forever, which must not stop the worker. */
function matches(text: string, pattern: string): boolean {
  try {
    return runInNewContext('new RegExp(pattern).test(text)', { pattern, text }, { timeout: 1000 }) as boolean;
  } catch (e) {
    throw new Error((e as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'The regular expression took longer than a second.' : `The regular expression is not valid: ${(e as Error).message}`);
  }
}

/** Reads data.items[0].name or $['odd name'].x. Answers undefined when there is nothing. `length` counts a list. */
export function readPath(data: unknown, path: string): unknown {
  const rest = path.trim().replace(/^\$\.?/, '');
  const keys: string[] = [];
  let at = 0;
  for (const m of rest.matchAll(/\[(\d+)\]|\[\s*'([^']*)'\s*\]|\[\s*"([^"]*)"\s*\]|\.?([^.[\]]+)/g)) {
    if (m.index !== at) break;
    keys.push((m[1] ?? m[2] ?? m[3] ?? m[4])!);
    at = m.index + m[0].length;
  }
  if (at !== rest.length) throw new Error(`"${path}" is not a valid path. Use for example data.items[0].name`);
  let value = data;
  for (const key of keys) {
    if (value === null || typeof value !== 'object') return undefined;
    if (Array.isArray(value) && key === 'length') value = value.length;
    else value = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
  }
  return value;
}
