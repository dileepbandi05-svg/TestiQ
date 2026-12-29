import { flat, typeOf, type Endpoint, type Schema } from './openapi.js';

export interface Before { endpoint: string; path?: Record<string, string>; body?: unknown; save: Record<string, string> }
/** One request with what must come back. The Java framework reads exactly this form. */
export interface Scenario {
  name: string; groups: string[]; kind: 'positive' | 'negative'; before?: Before[]; auth?: 'none' | 'invalid'; path?: Record<string, string>; query?: Record<string, string>; headers?: Record<string, string>;
  body?: unknown; status: number[]; fields?: Record<string, unknown>; has?: string[]; schema?: string;
}
export interface Recommended { scenarios: Scenario[]; /** What a person has to add, because the document does not say it. */ notes: string[] }

const POSITIVE = ['functional', 'regression'], READING = ['smoke', 'sanity', 'functional', 'regression'], NEGATIVE = ['negative', 'regression'];
const MOST_NEGATIVE = 15;
export const NOTHING = '999999999';

/** A value that fits a schema: the example of the document, or one made from its rules. The same schema always gives the same value. */
export function valueOf(schema: Schema, name = '', depth = 0): unknown {
  const s = flat(schema);
  if (s['example'] !== undefined) return s['example'];
  if (s['const'] !== undefined) return s['const'];
  if (s['default'] !== undefined && s['default'] !== null) return s['default'];
  if (Array.isArray(s['enum'])) return s['enum'].find((v: unknown) => v !== null) ?? null;
  switch (typeOf(s)) {
    case 'integer': case 'number': return number(s);
    case 'boolean': return true;
    case 'array': return depth > 5 ? [] : Array.from({ length: Math.min(Math.max(1, s['minItems'] ?? 1), 20) }, () => valueOf(s['items'] ?? {}, name, depth + 1));
    case 'object': return depth > 5 ? {} : bodyOf(s, depth);
    default: return text(s, name);
  }
}
function bodyOf(s: Schema, depth: number): Record<string, unknown> {
  return Object.fromEntries(Object.entries<Schema>(s['properties'] ?? {}).filter(([k, p]) => !flat(p)['readOnly'] && (Object.keys(p).length || s['required']?.includes(k))).map(([k, p]) => [k, valueOf(p, k, depth + 1)]));
}
function number(s: Schema): number {
  const step = s['multipleOf'] ?? 1;
  const low = s['minimum'] ?? (s['exclusiveMinimum'] !== undefined ? s['exclusiveMinimum'] + step : undefined), high = s['maximum'] ?? (s['exclusiveMaximum'] !== undefined ? s['exclusiveMaximum'] - step : undefined);
  const value = low ?? (high !== undefined && high < 1 ? high : 1);
  return s['multipleOf'] ? Math.ceil(value / step) * step : value;
}
const FORMATS: Record<string, string> = { date: '2030-01-15', 'date-time': '2030-01-15T10:30:00Z', time: '10:30:00Z', email: 'test-{{unique}}@example.com', uuid: '{{uuid}}', uri: 'https://example.com/', url: 'https://example.com/', hostname: 'example.com', ipv4: '192.0.2.1', ipv6: '2001:db8::1', byte: 'U2FtcGxl', password: '{{password}}' };
function text(s: Schema, name: string): string {
  const low = s['minLength'] ?? 0, high = s['maxLength'] ?? Infinity;
  if (FORMATS[s['format']]) return FORMATS[s['format']]!;
  if (/e-?mail$/i.test(name) && high >= 40) return FORMATS['email']!;
  if (s['pattern']) return `CHANGE-ME-${name}`; // no honest way to guess
  // Unique, so that a second run is not refused as a duplicate.
  const words = high >= 30 ? 'Sample {{unique}}' : 'Sample'.slice(0, high);
  return words.length < low ? words.padEnd(low, 'x') : words;
}
const needsPerson = (value: unknown): boolean => JSON.stringify(value ?? null).includes('CHANGE-ME');

const label = (e: Pick<Endpoint, 'method' | 'path'>): string => `${e.method} ${e.path}`;
const placeholders = (path: string): string[] => [...path.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]!);
const ok = (e: Endpoint): number[] => { const all = e.statuses.filter((s) => s >= 200 && s < 300); return all.length ? all : [200]; };

/** The request that makes the thing an address such as /members/{id} speaks of. */
function creatorOf(e: Endpoint, all: Endpoint[]): Before | undefined {
  const names = placeholders(e.path);
  const parent = /^(.*)\/\{([^{}]+)\}/.exec(e.path);
  if (names.length !== 1 || !parent) return undefined;
  const create = all.find((c) => c.method === 'POST' && c.path === parent[1]);
  const answer = create && Object.entries(create.definition.answers).find(([s, a]) => s.startsWith('2') && a.schema)?.[1].schema;
  if (!create || !answer) return undefined;
  const properties = flat(answer)['properties'] ?? {};
  const key = [names[0]!, 'id', 'uuid'].find((k) => properties[k]);
  if (!key) return undefined;
  const body = create.definition.body ? valueOf(create.definition.body.schema) : undefined;
  return needsPerson(body) ? undefined : { endpoint: label(create), ...(body !== undefined && { body }), save: { [names[0]!]: key } };
}

/** Positive and negative scenarios that follow from the document alone. */
export function recommend(e: Endpoint, all: Endpoint[], schemaFile?: string): Recommended {
  const { parameters, body: request, answers } = e.definition;
  const notes: string[] = [], scenarios: Scenario[] = [];
  const names = placeholders(e.path);
  const creator = creatorOf(e, all);
  const path: Record<string, string> = {};
  for (const name of names) {
    const p = parameters.find((x) => x.in === 'path' && x.name === name);
    const known = p && (p.schema['example'] ?? p.schema['default'] ?? p.schema['enum']?.[0]);
    if (creator) path[name] = `{{${name}}}`; else if (known !== undefined) path[name] = String(known); else notes.push(`${label(e)} needs a value for {${name}}. The document has no example, and no request that creates one.`);
  }
  const given = Object.keys(path).length === names.length;
  const query = Object.fromEntries(parameters.filter((p) => p.in === 'query' && p.required).map((p) => [p.name, String(valueOf(p.schema, p.name))]));
  const headers = Object.fromEntries(parameters.filter((p) => p.in === 'header' && p.required && !/^(authorization|accept|content-type)$/i.test(p.name)).map((p) => [p.name, String(valueOf(p.schema, p.name))]));
  const body = request ? valueOf(request.schema) : undefined;
  if (needsPerson(body) || needsPerson(query) || needsPerson(headers)) notes.push(`${label(e)} has values that follow a pattern. Replace CHANGE-ME in its data.`);
  const base = { ...(Object.keys(query).length && { query }), ...(Object.keys(headers).length && { headers }) };
  const complete = { ...(names.length && { path }), ...base, ...(body !== undefined && { body }) };
  const success = ok(e);
  const reading = ['GET', 'HEAD'].includes(e.method);
  if (given) scenarios.push({ name: 'valid request', kind: 'positive', groups: reading && !names.length ? READING : POSITIVE, ...(creator && { before: [creator] }), ...complete, status: success, ...(schemaFile && success.some((s) => answers[s]?.schema) && { schema: schemaFile }) });

  const refused: Scenario[] = [];
  const negative = (name: string, status: number[], change: Partial<Scenario>, preferred: number[] = []) => {
    const documented = preferred.filter((s) => e.statuses.includes(s));
    refused.push({ name, kind: 'negative', groups: NEGATIVE, ...complete, status: documented.length ? documented : status, ...change });
  };
  const anyPath = names.length ? { path: Object.fromEntries(names.map((n) => [n, path[n] && !creator ? path[n]! : '1'])) } : {};
  if (e.secured) {
    // If the protection is broken, a request that changes something must not hit a record that somebody needs.
    const target = reading || !names.length ? anyPath : creator ? { before: [creator], path } : { path: Object.fromEntries(names.map((n) => [n, NOTHING])) };
    negative('without sign-in', [401, 403], { auth: 'none', ...target }, [401, 403]);
    negative('with a wrong token', [401, 403], { auth: 'invalid', ...target }, [401, 403]);
  }
  if (names.length) {
    const numeric = parameters.filter((p) => p.in === 'path').every((p) => ['integer', 'number'].includes(typeOf(flat(p.schema))));
    const missing = Object.fromEntries(names.map((n) => [n, numeric ? NOTHING : parameters.find((p) => p.name === n)?.schema['format'] === 'uuid' ? '{{uuid}}' : 'does-not-exist']));
    negative('something that does not exist', [404], { path: missing }, [404]);
  }
  for (const p of parameters.filter((x) => x.in === 'query' && x.required)) { const { [p.name]: _, ...rest } = query; negative(`without the parameter ${p.name}`, [400, 422], { query: rest, ...anyPath }, [400, 422]); }
  for (const p of parameters.filter((x) => x.in === 'query')) for (const wrong of wrongValues(flat(p.schema), true).slice(0, 1)) negative(`parameter ${p.name} ${wrong.name}`, [400, 422], { query: { ...query, [p.name]: String(wrong.value) }, ...(given ? {} : anyPath) }, [400, 422]);
  if (request && typeof body === 'object' && body !== null && !Array.isArray(body)) {
    const s = flat(request.schema);
    const chain = creator && given ? { before: [creator] } : given ? {} : anyPath;
    for (const field of (s['required'] ?? []) as string[]) if (field in body) { const { [field]: _, ...rest } = body as Record<string, unknown>; negative(`without ${field}`, [400, 422], { body: rest, ...chain }, [400, 422]); }
    for (const [field, p] of Object.entries<Schema>(s['properties'] ?? {})) if (field in body) for (const wrong of wrongValues(flat(p), false)) negative(`${field} ${wrong.name}`, [400, 422], { body: { ...body, [field]: wrong.value }, ...chain }, [400, 422]);
  }
  if (refused.length > MOST_NEGATIVE) notes.push(`${label(e)} has ${refused.length} possible negative scenarios. The first ${MOST_NEGATIVE} are used.`);
  if (refused.some((s) => s.status.every((x) => !e.statuses.includes(x)))) notes.push(`${label(e)}: the document does not name the answer to wrong requests, so the usual ones are expected. Check them.`);
  return { scenarios: [...scenarios, ...refused.slice(0, MOST_NEGATIVE)], notes };
}

/** Values just outside the rules of a schema. */
function wrongValues(s: Schema, asText: boolean): { name: string; value: unknown }[] {
  const out: { name: string; value: unknown }[] = [];
  const type = typeOf(s);
  if (['integer', 'number'].includes(type)) {
    out.push({ name: 'is not a number', value: 'not-a-number' });
    if (s['minimum'] !== undefined) out.push({ name: `below ${s['minimum']}`, value: s['minimum'] - 1 });
    if (s['maximum'] !== undefined) out.push({ name: `above ${s['maximum']}`, value: s['maximum'] + 1 });
  } else if (type === 'boolean') out.push({ name: 'is not true or false', value: 'perhaps' });
  else if (type === 'string') {
    if (s['enum']) out.push({ name: 'is not an allowed value', value: 'not-allowed' });
    else if (s['format'] === 'email') out.push({ name: 'is not an email address', value: 'not-an-email' });
    else if (['date', 'date-time', 'uuid'].includes(s['format'])) out.push({ name: `is not a ${s['format']}`, value: 'wrong' });
    if (s['minLength'] > 0) out.push({ name: s['minLength'] === 1 ? 'is empty' : `shorter than ${s['minLength']}`, value: 'x'.repeat(s['minLength'] - 1) });
    if (s['maxLength'] < 5000) out.push({ name: `longer than ${s['maxLength']}`, value: 'x'.repeat(s['maxLength'] + 1) });
    if (!asText && !out.length) out.push({ name: 'is a number', value: 12345 });
  } else if (!asText) out.push({ name: `is not ${type === 'array' ? 'a list' : 'an object'}`, value: 'wrong' });
  return out;
}

/** The validator refuses addresses at names such as example.test, which test environments use. */
const EMAIL = '^[^@\\s]+@[^@\\s]+$';
/** A JSON schema for checking answers, without what only describes. */
export function answerSchema(s: Schema): Schema {
  if (Array.isArray(s)) return s.map(answerSchema);
  if (typeof s !== 'object' || s === null) return s;
  return Object.fromEntries(Object.entries(s).filter(([k]) => !['example', 'default', 'readOnly', 'writeOnly'].includes(k)).map(([k, v]) => k === 'format' && v === 'email' ? ['pattern', s['pattern'] ?? EMAIL] : k === 'properties' ? [k, Object.fromEntries(Object.entries<Schema>(v).filter(([, p]) => !p['writeOnly']).map(([n, p]) => [n, answerSchema(p)]))]
    : ['items', 'additionalProperties', 'allOf', 'anyOf', 'oneOf'].includes(k) ? [k, answerSchema(v)] : [k, v]));
}
