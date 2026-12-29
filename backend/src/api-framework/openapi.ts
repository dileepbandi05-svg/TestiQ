import { BadRequestException } from '@nestjs/common';
import { parse } from 'yaml';

export type Schema = { [key: string]: any };
export interface Parameter { name: string; in: string; required: boolean; schema: Schema }
export interface Definition { parameters: Parameter[]; body: { required: boolean; schema: Schema } | null; answers: Record<string, { description: string; schema: Schema | null }> }
export interface Endpoint { method: string; path: string; name: string; area: string; secured: boolean; statuses: number[]; definition: Definition }
export interface Document { title: string; version: string; prefix: string; endpoints: Endpoint[] }

const METHODS = ['get', 'head', 'options', 'post', 'put', 'patch', 'delete'];
const KEEP = ['type', 'format', 'enum', 'const', 'default', 'example', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minItems', 'maxItems', 'uniqueItems', 'required', 'readOnly', 'writeOnly'];
const MOST_NODES = 200_000;
const isObject = (v: unknown): v is Schema => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads OpenAPI 3 or Swagger 2, as JSON or YAML. References are filled in, so that every endpoint stands on its own. Nothing is fetched. */
export function readOpenApi(text: string, prefix?: string): Document {
  let root: any;
  try { root = parse(text, { maxAliasCount: 50 }); } catch (e) { throw new BadRequestException(`The document is neither valid JSON nor YAML: ${(e as Error).message.split('\n')[0]}`); }
  if (!isObject(root) || !(typeof root['openapi'] === 'string' || root['swagger'] === '2.0') || !isObject(root['paths'])) throw new BadRequestException('This is not an OpenAPI document. It needs "openapi" and "paths".');
  const reader = new Reader(root);
  const base = prefix ?? basePath(root);
  const endpoints: Endpoint[] = [];
  for (const [path, item] of Object.entries<any>(root['paths'])) {
    if (!path.startsWith('/') || !isObject(item)) continue;
    for (const method of METHODS) {
      const operation = item[method];
      if (isObject(operation)) endpoints.push(reader.endpoint(method.toUpperCase(), `${base}${path}`.replace(/(?<=.)\/$/, ''), operation, item));
    }
  }
  if (!endpoints.length) throw new BadRequestException('The document has no endpoints.');
  if (endpoints.length > 2000) throw new BadRequestException('The document has more than 2000 endpoints. Import a part of it.');
  return { title: String(root['info']?.title ?? ''), version: String(root['info']?.version ?? ''), prefix: base, endpoints };
}

/** The path that all addresses begin with. The server itself comes from the environment. */
function basePath(root: Schema): string {
  const url = root['swagger'] ? String(root['basePath'] ?? '') : String(root['servers']?.[0]?.url ?? '');
  if (url.includes('{')) return '';
  try { return new URL(url, 'http://server').pathname.replace(/\/+$/, ''); } catch { return ''; }
}

class Reader {
  private nodes = 0;
  constructor(private readonly root: Schema) {}

  private resolve(node: any, seen: string[]): { node: any; seen: string[] } {
    while (isObject(node) && typeof node['$ref'] === 'string') {
      const ref: string = node['$ref'];
      if (!ref.startsWith('#/')) throw new BadRequestException(`The document refers to another file: ${ref.slice(0, 200)}. Import a document that is complete in itself.`);
      if (seen.includes(ref)) return { node: {}, seen };
      seen = [...seen, ref];
      let at: any = this.root;
      for (const part of ref.slice(2).split('/')) {
        const key = decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~');
        at = (isObject(at) || Array.isArray(at)) && Object.hasOwn(at, key) ? (at as Schema)[key] : undefined;
      }
      if (at === undefined) throw new BadRequestException(`The document has no ${ref.slice(0, 200)}.`);
      node = at;
    }
    return { node, seen };
  }

  private schema(input: any, before: string[] = []): Schema {
    if (++this.nodes > MOST_NODES) throw new BadRequestException('The document is too large with all references filled in.');
    const { node, seen } = this.resolve(input, before);
    if (!isObject(node)) return {};
    const out: Schema = {};
    for (const key of KEEP) if (node[key] !== undefined) out[key] = node[key];
    if (out['example'] === undefined && Array.isArray(node['examples'])) out['example'] = node['examples'][0];
    for (const [flag, limit] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']] as const) { // booleans before version 3.1
      if (out[flag] === true) { out[flag] = out[limit]; delete out[limit]; } else if (out[flag] === false) delete out[flag];
    }
    if (isObject(node['properties'])) {
      out['type'] ??= 'object';
      out['properties'] = Object.fromEntries(Object.entries(node['properties']).filter(([k]) => k !== '__proto__').map(([k, v]) => [k, this.schema(v, seen)]));
    }
    if (!Array.isArray(out['required'])) delete out['required'];
    if (node['items'] !== undefined) out['items'] = this.schema(node['items'], seen);
    if (isObject(node['additionalProperties'])) out['additionalProperties'] = this.schema(node['additionalProperties'], seen); else if (node['additionalProperties'] === false) out['additionalProperties'] = false;
    for (const key of ['allOf', 'anyOf', 'oneOf']) if (Array.isArray(node[key])) out[key] = node[key].map((s: unknown) => this.schema(s, seen));
    if (node['nullable'] === true && typeof out['type'] === 'string') { out['type'] = [out['type'], 'null']; if (Array.isArray(out['enum'])) out['enum'] = [...out['enum'], null]; }
    return out;
  }
  private content(holder: Schema): Schema | null {
    if (holder['schema']) return this.schema(holder['schema']); // Swagger 2
    const media = holder['content'];
    if (!isObject(media)) return null;
    const json = Object.entries<any>(media).find(([type]) => /^application\/(?:[\w.+-]*\+)?json\b/i.test(type))?.[1];
    if (!isObject(json)) return null;
    const schema = this.schema(json['schema']);
    const example = json['example'] ?? this.resolve(Object.values<any>(json['examples'] ?? {})[0], []).node?.value;
    return example === undefined ? schema : { ...schema, example };
  }

  endpoint(method: string, path: string, o: Schema, item: Schema): Endpoint {
    const all = new Map<string, Schema>();
    for (const p of [...(item['parameters'] ?? []), ...(o['parameters'] ?? [])]) { const { node } = this.resolve(p, []); if (isObject(node)) all.set(`${node['in']} ${node['name']}`, node); }
    const parameters = [...all.values()].filter((p) => ['path', 'query', 'header'].includes(p['in']) && typeof p['name'] === 'string').map((p): Parameter => {
      const schema = p['schema'] ? this.schema(p['schema']) : this.schema(p);
      return { name: p['name'], in: p['in'], required: p['in'] === 'path' || p['required'] === true, schema: p['example'] !== undefined ? { ...schema, example: p['example'] } : schema };
    });
    const old = [...all.values()].find((p) => p['in'] === 'body');
    const request = old ?? (o['requestBody'] ? this.resolve(o['requestBody'], []).node as Schema : null);
    const schema = request ? this.content(request) : null;
    const answers: Definition['answers'] = {};
    for (const [status, answer] of Object.entries<any>(o['responses'] ?? {})) {
      const { node } = this.resolve(answer, []);
      if (isObject(node)) answers[status] = { description: String(node['description'] ?? '').slice(0, 500), schema: this.content(node) };
    }
    const security = (o['security'] ?? this.root['security'] ?? []) as unknown[];
    const area = String(o['tags']?.[0] ?? path.split('/').find((p) => p && !/^(?:api|v\d+|\{.*\})$/i.test(p)) ?? 'api');
    return {
      method, path, name: (String(o['summary'] ?? '').trim() || String(o['operationId'] ?? '').trim() || `${method} ${path}`).slice(0, 200), area: area.trim().slice(0, 100) || 'api',
      secured: Array.isArray(security) && security.length > 0 && security.every((s) => isObject(s) && Object.keys(s).length > 0),
      statuses: Object.keys(answers).filter((s) => /^[1-5]\d\d$/.test(s)).map(Number).sort(), definition: { parameters, body: schema ? { required: request!['required'] === true, schema } : null, answers },
    };
  }
}

/** A schema with everything of allOf in one place, and the first choice of oneOf and anyOf. */
export function flat(s: Schema): Schema {
  const parts = [...(s['allOf'] ?? []), ...(s['oneOf']?.slice(0, 1) ?? []), ...(s['anyOf']?.slice(0, 1) ?? [])].map(flat);
  if (!parts.length) return s;
  const { allOf: _a, oneOf: _o, anyOf: _y, ...own } = s;
  return [...parts, own].reduce<Schema>((all, p) => ({
    ...all, ...p, ...((all['properties'] || p['properties']) && { properties: { ...all['properties'], ...p['properties'] } }), ...((all['required'] || p['required']) && { required: [...new Set([...(all['required'] ?? []), ...(p['required'] ?? [])])] }),
  }), {});
}
export const typeOf = (s: Schema): string => { const t = Array.isArray(s['type']) ? s['type'].find((x) => x !== 'null') : s['type']; return t ?? (s['properties'] ? 'object' : s['items'] ? 'array' : 'string'); };
