import type { Tx } from '../db/db.service.js';
import { javaFiles, storedEndpoints } from './api-framework.controller.js';
import { isManaged, readProject, type SourceFile } from './checks.js';
import { className, JAVA, RESOURCES, testClass } from './generate.js';
import { flat, typeOf, type Endpoint, type Schema } from './openapi.js';
import { apiFrameworkOf } from './run.js';
import type { Scenario } from './scenarios.js';

/** What the model answers for one scenario. The endpoint is its position in the list that the model was given. */
export interface DraftScenario { endpoint: number; name: string; kind: 'positive' | 'negative'; signed_in: boolean; path: Pair[]; query: Pair[]; body: unknown; status: number; expect: Pair[]; criteria: number[] }
interface Pair { name: string; value: string }
const MOST = 12;

/** The endpoints that a text most likely speaks of. The order must stay the same between question and answer. */
export async function endpointsFor(tx: Tx, projectId: string, text: string): Promise<Endpoint[]> {
  const all = await storedEndpoints(tx, projectId);
  const words = [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3).map((w) => w.replace(/(?:ies|es|s)$/, '')))];
  return all.map((e, i) => { const own = `${e.path} ${e.name} ${e.area}`.toLowerCase(); return { e, i, points: words.filter((w) => own.includes(w)).length }; })
    .sort((a, b) => b.points - a.points || a.i - b.i).slice(0, MOST).map((x) => x.e);
}
const rules = (s: Schema): string => [typeOf(s), s['format'], s['enum'] && `one of ${s['enum'].slice(0, 10).join('/')}`, s['minLength'] !== undefined && `at least ${s['minLength']} characters`, s['maxLength'] !== undefined && `at most ${s['maxLength']} characters`, s['minimum'] !== undefined && `from ${s['minimum']}`, s['maximum'] !== undefined && `to ${s['maximum']}`].filter(Boolean).join(', ');
export function describeEndpoint(e: Endpoint): { label: string; name: string; secured: boolean; path: string[]; query: string[]; body: string[]; statuses: number[] } {
  const body = e.definition.body && flat(e.definition.body.schema);
  return {
    label: `${e.method} ${e.path}`, name: e.name, secured: e.secured, statuses: e.statuses,
    path: [...e.path.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]!), query: e.definition.parameters.filter((p) => p.in === 'query').map((p) => `${p.name}${p.required ? ' (required)' : ''}: ${rules(flat(p.schema))}`),
    body: body ? Object.entries<Schema>(body['properties'] ?? {}).slice(0, 25).map(([k, p]) => `${k}${body['required']?.includes(k) ? ' (required)' : ''}: ${rules(flat(p))}`) : [],
  };
}

/** Writes the scenarios of the model as data, and a test class that runs them. The model itself writes no code. */
export function filesOf(title: string, drafts: DraftScenario[], endpoints: Endpoint[], taken: Set<string>): { path: string; code: string; files: { path: string; code: string }[] } {
  const base = className(title.replace(/^API scenarios for (?:REQ-(\d+))?/, (_, n?: string) => n ? `Req ${n} ` : '').split(/\s+/).slice(0, 7).join(' '), 'Req');
  let name = base;
  for (let n = 2; taken.has(`${JAVA}tests/${name}Test.java`.toLowerCase()); n++) name = `${base}${n}`;
  const folder = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  const groups = new Map<number, DraftScenario[]>();
  for (const d of drafts) groups.set(d.endpoint, [...(groups.get(d.endpoint) ?? []), d]);
  const files: { path: string; code: string }[] = [];
  const tests = [...groups].map(([position, list], i) => {
    const e = endpoints[position - 1]!;
    const pairs = (p: Pair[]) => Object.fromEntries(p.map((x) => [x.name, x.value]));
    const scenarios = list.map((d): Scenario => ({
      name: d.name, kind: d.kind, groups: d.kind === 'negative' ? ['negative', 'regression'] : ['functional', 'regression'], ...(!d.signed_in && { auth: 'none' as const }),
      ...(d.path.length && { path: pairs(d.path) }), ...(d.query.length && { query: pairs(d.query) }), ...(d.body !== null && d.body !== undefined && { body: d.body }), status: [d.status], ...(d.expect.length && { fields: pairs(d.expect) }),
    }));
    const data = `data/${folder}/${i + 1}.json`;
    files.push({ path: `${RESOURCES}${data}`, code: `${JSON.stringify(scenarios, null, 2)}\n` });
    return { name: `scenarios${i + 1}`, title: `${e.method} ${e.path}`, data, scenarios, call: `Call.to(Endpoint.of("${e.method} ${e.path}"))` };
  });
  return { path: `${JAVA}tests/${name}Test.java`, code: testClass(`${name}Test`, 'import framework.Call;\nimport framework.Endpoint;\n', '', tests).replace('import framework.ApiTest;\nimport framework.Scenario;\nimport org.testng.ITestNGMethod;\nimport org.testng.annotations.DataProvider;\nimport org.testng.annotations.Test;\nimport framework.Call;\nimport framework.Endpoint;\n', 'import framework.ApiTest;\nimport framework.Call;\nimport framework.Endpoint;\nimport framework.Scenario;\nimport org.testng.ITestNGMethod;\nimport org.testng.annotations.DataProvider;\nimport org.testng.annotations.Test;\n'), files };
}

/** What is wrong with new files of the framework. */
export async function javaProblems(tx: Tx, projectId: string, files: SourceFile[]): Promise<string[]> {
  if (!(await apiFrameworkOf(tx, projectId))) return ['This project has no API framework yet. Set it up on the page API Automation.'];
  const all = await javaFiles(tx, projectId);
  const own = new Set(files.map((f) => f.path));
  return [...files.filter((f) => isManaged(f.path)).map((f) => `${f.path} belongs to TestiQ.`),
    ...readProject([...all.filter((f) => !own.has(f.path)), ...files]).problems.filter((p) => own.has(p.path) && p.kind === 'convention').map((p) => `${p.path}, line ${p.line}: ${p.message}`)];
}
