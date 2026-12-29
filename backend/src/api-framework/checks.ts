import { parse as parseCsv } from './csv.js';
import { JAVA, RESOURCES } from './generate.js';
import { readJava, type EndpointUse, type JavaFile } from './java-source.js';

export interface SourceFile { path: string; content: string }
/** convention: where a file leaves the structure of the framework. assertion: what a test does not check. */
export interface Problem { path: string; line: number; kind: 'convention' | 'assertion'; message: string }
export const SUITES = ['smoke', 'sanity', 'functional', 'negative', 'regression'];
const MANAGED = new RegExp(`^(?:api/pom\\.xml$|api/suites/(?:all|${SUITES.join('|')})\\.xml$|${JAVA}framework/|${RESOURCES}META-INF/)`);
/** Files that TestiQ keeps up to date. */
export const isManaged = (path: string): boolean => MANAGED.test(path);
const CHECKS_BODY = /\.\s*(?:field|has|contains|schema|header|under|body|save|as|value|run|matches)\s*\(|\bassert\w*\s*[.(]|\bAssert\b/;

export interface Inventory {
  tests: { path: string; className: string; title: string; groups: string[]; line: number }[];
  endpoints: (EndpointUse & { file: string })[]; services: { path: string; name: string }[]; models: { path: string; name: string }[]; keywords: string[]; data: { path: string; rows: number }[];
}
export function readProject(files: SourceFile[]): { inventory: Inventory; problems: Problem[] } {
  const inventory: Inventory = { tests: [], endpoints: [], services: [], models: [], keywords: [], data: [] };
  const problems: Problem[] = [];
  const seen = new Map<string, string>();
  for (const f of files) {
    if (isManaged(f.path)) continue;
    const say = (line: number, kind: Problem['kind'], message: string) => problems.push({ path: f.path, line, kind, message });
    if (f.path.endsWith('.java')) {
      const java = readJava(f.content);
      checkJava(f.path, java, say);
      const type = java.className;
      if (f.path.startsWith(`${JAVA}tests/`)) for (const t of java.tests) inventory.tests.push({ path: f.path, className: `${java.package}.${type}`, title: t.title, groups: t.groups, line: t.line });
      if (java.base === 'KeywordTests') inventory.tests.push({ path: f.path, className: `${java.package}.${type}`, title: 'Keyword test', groups: SUITES, line: 1 });
      if (java.base === 'FeatureTests') inventory.tests.push({ path: f.path, className: `${java.package}.${type}`, title: 'Scenario', groups: SUITES, line: 1 });
      if (f.path.startsWith(`${JAVA}services/`)) inventory.services.push({ path: f.path, name: type });
      if (f.path.startsWith(`${JAVA}models/`)) inventory.models.push({ path: f.path, name: type });
      if (f.path.startsWith(`${JAVA}keywords/`)) inventory.keywords.push(...[...f.content.matchAll(/"([^"]+)"\s*,\s*\(\s*\w+\s*,\s*\w+\s*,\s*\w+\s*\)\s*->/g)].map((m) => m[1]!));
      for (const e of java.endpoints) {
        inventory.endpoints.push({ ...e, file: f.path });
        if (!f.path.startsWith(`${JAVA}endpoints/`)) continue;
        const key = `${e.method} ${e.path}`, other = seen.get(key);
        if (other) say(e.line, 'convention', `${key} is defined a second time. It is already in ${other}.`); else seen.set(key, f.path);
      }
    } else if (/\.json$/.test(f.path)) checkJson(f, inventory, say);
    else if (/\.csv$/.test(f.path)) checkCsv(f, inventory, say);
    else if (f.path.endsWith('.feature')) checkFeature(f, inventory, say);
  }
  return { inventory, problems };
}

type Say = (line: number, kind: Problem['kind'], message: string) => void;
function checkJava(path: string, j: JavaFile, say: Say): void {
  const folder = path.slice(JAVA.length).split('/').slice(0, -1).join('.');
  const file = path.split('/').at(-1)!.replace('.java', '');
  if (j.package !== folder) say(1, 'convention', `The package must be ${folder}, as the folder.`);
  if (j.className && j.className !== file) say(1, 'convention', `The class must be named ${file}, as the file.`);
  if (/\bThread\s*\.\s*sleep\b/.test(j.code)) say(lineOf(j.code, /\bThread\s*\.\s*sleep\b/), 'convention', 'It waits a fixed time. Ask again until the answer is ready, with a limit.');
  if (/\bRestAssured\s*\.\s*(?:reset|replaceFiltersWith)\b/.test(j.code)) say(lineOf(j.code, /\bRestAssured\s*\.\s*(?:reset|replaceFiltersWith)\b/), 'convention', 'This switches off the evidence and the protection of production.');
  for (const l of j.literals) {
    if (/^https?:\/\/(?!example\.(?:com|org|net)|json-schema\.org)/i.test(l.text)) say(l.line, 'convention', 'It has a fixed address. The address comes from the environment.');
    if (/^(?:Bearer|Basic)\s+[\w.~+/=-]{8,}$/.test(l.text) || /^eyJ[\w-]{10,}\./.test(l.text)) say(l.line, 'convention', 'It has a token in the code. Store it as a secret of the environment.');
  }
  if (!path.startsWith(`${JAVA}tests/`)) { if (j.tests.length) say(j.tests[0]!.line, 'convention', 'Tests belong into the folder tests, in a class whose name ends in Test.'); return; }
  if (!file.endsWith('Test')) { if (j.tests.length) say(j.tests[0]!.line, 'convention', 'The name of a test class must end in Test, otherwise it never runs.'); return; }
  if (!j.tests.length && !['KeywordTests', 'FeatureTests'].includes(j.base)) say(1, 'convention', 'This class has no test.');
  if (j.tests.length && !j.base) say(1, 'convention', 'A test class extends ApiTest, so that kept values do not leak into other classes.');
  const titles = new Set<string>();
  for (const t of j.tests) {
    if (titles.has(t.title)) say(t.line, 'convention', `Another test of this class is also called "${t.title}".`);
    titles.add(t.title);
    if (!t.groups.some((g) => SUITES.includes(g))) say(t.line, 'convention', `"${t.title}" is in no suite. Give it groups such as smoke or regression.`);
    for (const name of t.dependsOn) {
      const before = j.tests.find((x) => x.method === name);
      const missing = before ? t.groups.filter((g) => !before.groups.includes(g)) : [];
      if (missing.length) say(t.line, 'convention', `"${t.title}" needs ${name}, which is not in ${missing.join(', ')}. TestNG refuses such a suite.`);
    }
    const sends = /\.\s*send\s*\(|\bgiven\s*\(|\.\s*run\s*\(/.test(t.body), status = /\.\s*(?:status|statusCode|run)\s*\(/.test(t.body);
    if (!sends && !CHECKS_BODY.test(t.body)) say(t.line, 'assertion', `"${t.title}" checks nothing.`);
    else if (sends && !status) say(t.line, 'assertion', `"${t.title}" does not check the status of the answer.`);
    if (sends && status && !CHECKS_BODY.test(t.body) && !/\.\s*status(?:Code)?\s*\(\s*(?:204|3\d\d|4\d\d)\s*\)/.test(t.body)) say(t.line, 'assertion', `"${t.title}" checks only the status. Check a value or the schema of the answer too.`);
  }
}
const lineOf = (code: string, what: RegExp): number => code.slice(0, code.search(what)).split('\n').length;

function checkJson(f: SourceFile, all: Inventory, say: Say): void {
  let value: unknown;
  try { value = JSON.parse(f.content); } catch (e) { say(1, 'convention', `This is not valid JSON: ${(e as Error).message}`); return; }
  if (f.path === `${RESOURCES}config/environments.json`) {
    const find = (v: unknown, name: string): void => {
      if (typeof v === 'object' && v) for (const [k, x] of Object.entries(v)) find(x, k);
      else if (typeof v === 'string' && v && /password$|^(?:client_?secret|api_?key|access_?token|bearer)$/i.test(name) && !v.includes('{{')) say(lineOf(f.content, new RegExp(`"${name}"`)), 'convention', `"${name}" looks like a secret. Store it with the environment and refer to it by name.`);
    };
    find(value, '');
    return;
  }
  if (!f.path.startsWith(`${RESOURCES}data/`) || !Array.isArray(value)) return;
  all.data.push({ path: f.path, rows: value.length });
  for (const s of value as Record<string, any>[]) {
    if (typeof s !== 'object' || s === null || !('kind' in s || 'status' in s)) continue;
    const name = String(s['name'] ?? '');
    const line = name ? Math.max(1, f.content.slice(0, Math.max(0, f.content.indexOf(JSON.stringify(name)))).split('\n').length) : 1;
    if (!name) say(1, 'convention', 'A scenario has no name.');
    if (!Array.isArray(s['status']) || !s['status'].length) say(line, 'assertion', `"${name}" does not say which status is expected.`);
    else if (s['kind'] === 'positive' && !s['schema'] && !s['has'] && !s['fields'] && !s['status'].includes(204)) say(line, 'assertion', `"${name}" checks only the status. Add fields, has or schema.`);
    if (!Array.isArray(s['groups']) || !s['groups'].some((g: string) => SUITES.includes(g))) say(line, 'convention', `"${name}" is in no suite. Give it groups such as smoke or negative.`);
    if (JSON.stringify(s).includes('CHANGE-ME')) say(line, 'convention', `"${name}" still has a value to fill in: CHANGE-ME.`);
  }
}
function checkCsv(f: SourceFile, all: Inventory, say: Say): void {
  const rows = parseCsv(f.content);
  if (!f.path.startsWith(`${RESOURCES}keywords/`)) { if (f.path.startsWith(`${RESOURCES}data/`)) all.data.push({ path: f.path, rows: Math.max(0, rows.length - 1) }); return; }
  const [head, ...body] = rows;
  const at = (name: string) => head?.values.indexOf(name) ?? -1;
  if (at('test') < 0 || at('keyword') < 0) { say(1, 'convention', 'A keyword table needs the columns test, groups, keyword, target, value.'); return; }
  let now: { name: string; line: number; sent: boolean; status: boolean } | undefined;
  const end = () => { if (now?.sent && !now.status) say(now.line, 'assertion', `"${now.name}" sends a request without checking its status.`); };
  for (const r of body) {
    const name = r.values[at('test')]?.trim();
    if (name) {
      end(); now = { name, line: r.line, sent: false, status: false };
      if (!r.values[at('groups')]?.split(/[ ;]+/).some((g) => SUITES.includes(g))) say(r.line, 'convention', `"${name}" is in no suite. Write for example smoke regression in the column groups.`);
    }
    const keyword = r.values[at('keyword')]?.trim().toLowerCase();
    if (keyword === 'send' && now) {
      now.sent = true;
      const use = /^([A-Z]+)\s+(\/\S*)$/.exec(r.values[at('target')]?.trim() ?? '');
      if (use) all.endpoints.push({ method: use[1]!, path: use[2]!, line: r.line, file: f.path }); else say(r.line, 'convention', 'send needs an endpoint such as GET /members.');
    }
    if (keyword === 'status' && now) now.status = true;
  }
  end();
}
function checkFeature(f: SourceFile, all: Inventory, say: Say): void {
  let now: { name: string; line: number; sent: boolean; status: boolean } | undefined;
  const end = () => { if (now?.sent && !now.status) say(now.line, 'assertion', `"${now.name}" sends a request without checking its status.`); };
  for (const [i, line] of f.content.split('\n').entries()) {
    const start = /^\s*Scenario(?: Outline)?:\s*(.*)$/.exec(line);
    if (start) { end(); now = { name: start[1]!.trim(), line: i + 1, sent: false, status: false }; }
    const send = /the request "([A-Z]+) (\/[^"\s]*)" is sent/.exec(line);
    if (send && now) { now.sent = true; all.endpoints.push({ method: send[1]!, path: send[2]!, line: i + 1, file: f.path }); }
    if (/the status is \d+/.test(line) && now) now.status = true;
  }
  end();
}
