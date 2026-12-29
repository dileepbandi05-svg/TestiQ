import { flat, typeOf, type Endpoint, type Schema } from './openapi.js';
import { answerSchema, recommend, valueOf, type Scenario } from './scenarios.js';

export interface GeneratedFile { path: string; content: string }
export const JAVA = 'api/src/test/java/', RESOURCES = 'api/src/test/resources/';
const RESERVED = new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null var record yield to run'.split(' '));

const words = (text: string): string[] => text.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
const upper = (w: string): string => w[0]!.toUpperCase() + w.slice(1).toLowerCase();
/** The name of a class made from any text. */
export const className = (text: string, otherwise = 'Api'): string => { const name = words(text).map(upper).join('').slice(0, 60); return /^[A-Za-z]/.test(name) ? name : `${otherwise}${name}`; };
export const memberName = (text: string, otherwise = 'call'): string => { const name = className(text, upper(otherwise)); const low = name[0]!.toLowerCase() + name.slice(1); return RESERVED.has(low) ? `${low}Value` : low; };
const kebab = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const quote = (text: string): string => JSON.stringify(text).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** GET /members/{id} becomes getMembersById when the document gives no better name. */
function callName(e: Endpoint, taken: Set<string>): string {
  const given = e.name === `${e.method} ${e.path}` ? '' : e.name;
  const base = given && words(given).length <= 8 ? given : `${e.method.toLowerCase()} ${e.path.replace(/\{([^{}]+)\}/g, 'by $1')}`;
  let name = memberName(base);
  for (let n = 2; taken.has(name); n++) name = `${memberName(base)}${n}`;
  taken.add(name);
  return name;
}

/** Endpoint, service, model, payload, data and test files for endpoints. One group of files for each area of the document. */
export function generate(chosen: Endpoint[], all: Endpoint[]): { files: GeneratedFile[]; notes: string[] } {
  const files: GeneratedFile[] = [], notes: string[] = [];
  const areas = new Map<string, Endpoint[]>();
  for (const e of chosen) areas.set(className(e.area), [...(areas.get(className(e.area)) ?? []), e]);
  for (const [area, endpoints] of areas) {
    const taken = new Set<string>(['answer', 'values']);
    const folder = kebab(area), field = memberName(area, 'service');
    const parts = endpoints.map((e) => {
      const name = callName(e, taken);
      const answer = Object.entries(e.definition.answers).find(([s, a]) => s.startsWith('2') && a.schema)?.[1].schema ?? null;
      const schemaFile = answer ? `schemas/${folder}/${kebab(name)}.json` : undefined;
      const { scenarios, notes: open } = recommend(e, all, schemaFile);
      notes.push(...open);
      return { e, name, constant: kebab(name).replaceAll('-', '_').toUpperCase(), answer, schemaFile, scenarios, data: `data/${folder}/${kebab(name)}.json`, parameters: [...e.path.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]!) };
    });
    const java = (path: string, content: string) => files.push({ path: `${JAVA}${path}.java`, content });
    java(`endpoints/${area}Endpoints`, `package endpoints;\n\nimport framework.Endpoint;\n\npublic final class ${area}Endpoints {\n${parts.map((p) => `  public static final Endpoint ${p.constant} = Endpoint.${['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(p.e.method) ? `${p.e.method.toLowerCase()}(${quote(p.e.path)})` : `of(${quote(`${p.e.method} ${p.e.path}`)})`}${p.e.secured ? '' : '.open()'};\n`).join('')}\n  private ${area}Endpoints() {}\n}\n`);
    const body = parts.some((p) => p.e.definition.body);
    java(`services/${area}Service`, `package services;\n\nimport endpoints.${area}Endpoints;\nimport framework.ApiService;\nimport framework.Call;\n\npublic class ${area}Service extends ApiService {\n${parts.map((p) => {
      const names = p.parameters.map((n) => memberName(n, 'value'));
      const start = `return to(${area}Endpoints.${p.constant})`;
      return `  /** ${p.e.name.replace(/\*\//g, '* /').replace(/[^\x20-\x7e]/g, '')} */\n  public Call ${p.name}() { ${start}; }\n${names.length ? `  public Call ${p.name}(${names.map((n) => `Object ${n}`).join(', ')}) { ${start}${p.parameters.map((n, i) => `.path(${quote(n)}, ${names[i]})`).join('')}; }\n` : ''}`;
    }).join('')}}\n`);
    for (const p of parts) {
      const schema = p.e.definition.body && flat(p.e.definition.body.schema);
      if (schema && typeOf(schema) === 'object' && schema['properties']) java(`models/${className(p.name)}Request`, record(`${className(p.name)}Request`, schema));
      if (p.schemaFile) files.push({ path: `${RESOURCES}${p.schemaFile}`, content: json(answerSchema(p.answer!)) });
      files.push({ path: `${RESOURCES}${p.data}`, content: json(p.scenarios) });
      if (p.e.definition.body) files.push({ path: `${RESOURCES}payloads/${folder}/${kebab(p.name)}.json`, content: json(valueOf(p.e.definition.body.schema)) });
    }
    if (body) java(`payloads/${area}Payloads`, `package payloads;\n\nimport framework.Payload;\n\n/** Valid request bodies. Change single values with set(...) and without(...). */\npublic final class ${area}Payloads {\n${parts.filter((p) => typeOf(flat(p.e.definition.body?.schema ?? { type: 'none' })) === 'object').map((p) => `  public static Payload ${p.name}() { return Payload.from("payloads/${folder}/${kebab(p.name)}.json"); }\n`).join('')}\n  private ${area}Payloads() {}\n}\n`);
    java(`tests/${area}Test`, testClass(`${area}Test`, `import services.${area}Service;\n`, `  private final ${area}Service ${field} = new ${area}Service();\n`, parts.map((p) => ({ name: p.name, title: `${p.e.name.replace(/[^\x20-\x7e]/g, '').trim() || p.name}`, data: p.data, scenarios: p.scenarios, call: `${field}.${p.name}()` }))));
  }
  return { files, notes };
}

export function testClass(name: string, imports: string, fields: string, tests: { name: string; title: string; data: string; scenarios: Scenario[]; call: string }[]): string {
  const titles = new Set<string>();
  return `package tests;\n\nimport framework.ApiTest;\nimport framework.Scenario;\nimport org.testng.ITestNGMethod;\nimport org.testng.annotations.DataProvider;\nimport org.testng.annotations.Test;\n${imports}\npublic class ${name} extends ApiTest {\n${fields}${tests.filter((t) => t.scenarios.length).map((t) => {
    let title = t.title;
    for (let n = 2; titles.has(title); n++) title = `${t.title} (${n})`;
    titles.add(title);
    const groups = ['smoke', 'sanity', 'functional', 'negative', 'regression'].filter((g) => t.scenarios.some((s) => s.groups.includes(g)));
    return `\n  @DataProvider public Object[][] ${t.name}Data(ITestNGMethod method) { return Scenario.rows(method, ${quote(t.data)}, null); }\n\n  @Test(description = ${quote(title)}, dataProvider = "${t.name}Data", groups = {${groups.map(quote).join(', ')}})\n  public void ${t.name}(Scenario scenario) { scenario.run(${t.call}); }\n`;
  }).join('')}}\n`;
}

/** The body of a request as a Java record. */
function record(name: string, s: Schema): string {
  const fields = Object.entries<Schema>(s['properties']).filter(([, p]) => !flat(p)['readOnly']).map(([key, p]) => ({ key, field: memberName(key, 'value'), type: javaType(flat(p)) }));
  const used = new Set<string>();
  for (const f of fields) { const base = f.field; for (let n = 2; used.has(f.field); n++) f.field = `${base}${n}`; used.add(f.field); }
  const imports = [...(fields.some((f) => f.field !== f.key) ? ['com.fasterxml.jackson.annotation.JsonProperty'] : []), ...(fields.some((f) => f.type.startsWith('List')) ? ['java.util.List'] : []), ...(fields.some((f) => f.type.includes('Map')) ? ['java.util.Map'] : [])];
  return `package models;\n\n${imports.map((i) => `import ${i};\n`).join('')}${imports.length ? '\n' : ''}public record ${name}(${fields.map((f) => `${f.field === f.key ? '' : `@JsonProperty(${quote(f.key)}) `}${f.type} ${f.field}`).join(', ')}) {}\n`;
}
function javaType(s: Schema): string {
  switch (typeOf(s)) {
    case 'integer': return 'Long';
    case 'number': return 'Double';
    case 'boolean': return 'Boolean';
    case 'array': return `List<${javaType(flat(s['items'] ?? {}))}>`;
    case 'object': return 'Map<String, Object>';
    default: return 'String';
  }
}
