import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Api, Notice, type Page } from '../../core/api';
import { control, Ui } from '../../core/ui';
import { choices, environments } from '../auto/jobs';

export interface Endpoint {
  id: string | null; method: string; path: string; name: string; area: string; secured: boolean | null; source: 'openapi' | 'code' | 'calls'; documented: number[]; seen: { status: number; count: number }[]; tests: { id: string; path: string }[];
  calls: number; averageMs: number | null; p95Ms: number | null; lastStatus: number | null; lastAt: string | null; changedAt: string | null;
}
export interface Overview {
  framework: { cucumber: boolean; threads: number } | null; outdated: boolean; coverage: { endpoints: number; called: number; statuses: number; seenStatuses: number }; endpoints: Endpoint[];
  failing: { resultId: string; jobId: string; jobNumber: number; fileId: string | null; filePath: string; title: string; message: string; at: string; defects: { id: string; number: number; status: string }[] }[];
  advice: { kind: string; text: string; endpoints: string[]; scriptIds: string[] }[]; suites: { name: string; fileId: string | null; tests: number | null }[];
  tests: { path: string; className: string; title: string; groups: string[]; line: number; fileId: string; status: string }[];
  parts: { services: Part[]; models: Part[]; keywords: string[]; data: { path: string; rows: number; fileId: string }[] }; problems: { path: string; line: number; kind: 'convention' | 'assertion'; message: string; fileId: string }[];
}
interface Part { path: string; name: string; fileId: string }
export const SUITES = ['smoke', 'sanity', 'functional', 'negative', 'regression'];
export interface Wanted { suite?: string; suiteFileId?: string; scriptIds?: string[] }

/** Production needs a decision about requests that change data. Without a clear yes they are refused. */
async function productionChoice(ui: Ui, name: string): Promise<{ confirmProduction: true; allowChanges: boolean } | undefined> {
  let choice: { confirmProduction: true; allowChanges: boolean } | undefined;
  await ui.form({
    title: 'Use the production environment?', action: 'Use production', text: 'The requests go to the live application.',
    fields: [
      { name: 'changes', label: 'Requests that change data', type: 'select', hint: 'POST, PUT, PATCH and DELETE', options: [{ value: 'no', label: 'Refuse them. Tests that need them fail' }, { value: 'yes', label: 'Send them, and change real data' }] },
      { name: 'name', label: 'Name of the environment', hint: 'Needed only to send requests that change data' },
    ],
    form: new FormGroup({ changes: control('no'), name: control('') }),
    submit: async (v) => {
      const allowChanges = v['changes'] === 'yes';
      if (allowChanges && v['name'].trim() !== name) throw new Notice(`Type ${name} to allow requests that change real data.`);
      choice = { confirmProduction: true, allowChanges };
    },
  });
  return choice;
}

/** Starts a run of Java API tests and resolves to its id. */
export async function startJavaRun(api: Api, ui: Ui, pid: string, wanted: Wanted = {}): Promise<string | undefined> {
  const all = await environments(api, ui, pid);
  if (!all) return undefined;
  let id: string | undefined;
  const chosen = !!(wanted.suite ?? wanted.suiteFileId ?? wanted.scriptIds);
  await ui.form({
    title: wanted.suite ? `Run the suite ${wanted.suite}` : wanted.scriptIds ? `Run ${wanted.scriptIds.length === 1 ? 'this test class' : `${wanted.scriptIds.length} test classes`}` : 'Run API tests', action: 'Start run',
    fields: [
      ...(chosen ? [] : [{ name: 'suite', label: 'Suite', type: 'select' as const, options: [{ value: '', label: 'All approved tests' }, ...SUITES.map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) }))] }]),
      { name: 'environmentId', label: 'Environment', type: 'select', options: choices(all) },
    ],
    form: new FormGroup({ suite: control(wanted.suite ?? ''), environmentId: control((all.find((e) => e.kind !== 'production') ?? all[0]!).id) }),
    submit: async (v) => {
      const environment = all.find((e) => e.id === v['environmentId'])!;
      const extra = environment.kind === 'production' ? await productionChoice(ui, environment.name) : {};
      if (!extra) throw new Notice('Not started.');
      id = (await api.send<{ id: string }>('POST', `projects/${pid}/api-automation/runs`, { ...wanted, environmentId: v['environmentId'], suite: v['suite'] || undefined, ...extra })).id;
    },
  });
  return id;
}

export async function frameworkForm(api: Api, ui: Ui, pid: string, now: Overview['framework']): Promise<boolean> {
  return ui.form({
    title: 'API test framework', action: 'Save', text: 'Adds the Java files of the framework. Your own files are never changed. New example tests wait for approval.',
    fields: [
      { name: 'cucumber', label: 'Cucumber feature files', type: 'select', options: [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes, also write tests as feature files' }] },
      { name: 'threads', label: 'Test classes at the same time', hint: '1 to 8' },
    ],
    form: new FormGroup({ cucumber: control(now?.cucumber ? 'yes' : 'no'), threads: control(String(now?.threads ?? 4), Validators.required, Validators.pattern(/^[1-8]$/)) }),
    submit: (v) => api.send('PUT', `projects/${pid}/api-automation`, { cucumber: v['cucumber'] === 'yes', threads: Number(v['threads']) }),
  });
}

/** Asks for the file, then says what changed. */
export async function importOpenApi(api: Api, ui: Ui, pid: string): Promise<string | undefined> {
  const file = await ui.pickFile('.json,.yaml,.yml');
  if (!file) return undefined;
  if (file.size > 3_000_000) { ui.toast('The document is larger than 3 MB.'); return undefined; }
  const document = await file.text();
  let said: string | undefined;
  await ui.form({
    title: `Import ${file.name}`, action: 'Import', text: 'Replaces the endpoint list of this project. What earlier runs called stays recorded.',
    fields: [{ name: 'prefix', label: 'Paths begin with', hint: 'Such as /api/v1. Empty takes it from the document.' }],
    form: new FormGroup({ prefix: control('', Validators.pattern(/^(?:\/[\w.~-]+)*$/)) }),
    submit: async (v) => {
      const r = await api.send<{ title: string; version: string; endpoints: number; added: string[]; changed: string[]; removed: string[] }>('POST', `projects/${pid}/api-automation/openapi`, { document, ...(v['prefix'] && { prefix: v['prefix'] }) });
      said = `${r.title || file.name} ${r.version}: ${r.endpoints} endpoints. ${r.added.length} new, ${r.changed.length} changed, ${r.removed.length} removed.`;
    },
  });
  return said;
}

/** Asks the local AI for scenarios. Resolves to the request, or undefined. */
export async function scenarioRequest(api: Api, ui: Ui, pid: string): Promise<{ task: string; requirementId?: string; text?: string; count: number } | undefined> {
  const requirements = await api.get<Page<{ id: string; number: number; title: string }>>(`projects/${pid}/requirements`, { pageSize: 100 }).then((r) => r.items, () => []);
  let wanted: { task: string; requirementId?: string; text?: string; count: number } | undefined;
  await ui.form({
    title: 'API scenarios from a requirement', action: 'Ask', text: 'The local AI reads the requirement and the endpoints that fit it. You review what it writes before it becomes a file.',
    fields: [
      { name: 'requirementId', label: 'Requirement', type: 'select', options: [{ value: '', label: 'None, I describe it below' }, ...requirements.map((r) => ({ value: r.id, label: `REQ-${r.number} ${r.title}` }))] },
      { name: 'text', label: 'Description or wishes', type: 'textarea' }, { name: 'count', label: 'Scenarios', hint: '1 to 15' },
    ],
    form: new FormGroup({ requirementId: control(requirements[0]?.id ?? ''), text: control('', Validators.maxLength(4000)), count: control('6', Validators.required, Validators.pattern(/^([1-9]|1[0-5])$/)) }),
    submit: async (v) => {
      if (!v['requirementId'] && v['text'].trim().length < 10) throw new Notice('Choose a requirement, or describe what the API must do.');
      wanted = { task: 'api_scenarios', requirementId: v['requirementId'] || undefined, text: v['text'].trim() || undefined, count: Number(v['count']) };
    },
  });
  return wanted;
}

const JAVA = 'api/src/test/java/';
export const FILE_KINDS = [
  { value: 'test', label: 'Test class', folder: `${JAVA}tests/`, end: 'Test.java' }, { value: 'endpoints', label: 'Endpoints', folder: `${JAVA}endpoints/`, end: 'Endpoints.java' }, { value: 'service', label: 'Service', folder: `${JAVA}services/`, end: 'Service.java' },
  { value: 'model', label: 'Model', folder: `${JAVA}models/`, end: '.java' }, { value: 'payloads', label: 'Payloads', folder: `${JAVA}payloads/`, end: 'Payloads.java' }, { value: 'scenarios', label: 'Scenarios (JSON)', folder: 'api/src/test/resources/data/', end: '.json' },
  { value: 'csv', label: 'Test data (CSV)', folder: 'api/src/test/resources/data/', end: '.csv' }, { value: 'keywords', label: 'Keyword table (CSV)', folder: 'api/src/test/resources/keywords/', end: '.csv' },
  { value: 'feature', label: 'Feature file', folder: 'api/src/test/resources/features/', end: '.feature' }, { value: 'schema', label: 'JSON schema', folder: 'api/src/test/resources/schemas/', end: '.json' }, { value: 'suite', label: 'Suite (TestNG XML)', folder: 'api/suites/', end: '.xml' },
];
/** What a new file starts with. */
export function javaStarter(kind: string, name: string): string {
  const field = name[0]!.toLowerCase() + name.slice(1);
  switch (kind) {
    case 'test': return `package tests;\n\nimport static org.hamcrest.Matchers.notNullValue;\n\nimport framework.ApiTest;\nimport framework.Call;\nimport framework.Endpoint;\nimport org.testng.annotations.Test;\n\npublic class ${name}Test extends ApiTest {\n  @Test(description = "Describe what is checked", groups = {"functional", "regression"})\n  public void ${field}() {\n    Call.to(Endpoint.get("/api/${field}")).send().status(200).field("id", notNullValue());\n  }\n}\n`;
    case 'endpoints': return `package endpoints;\n\nimport framework.Endpoint;\n\npublic final class ${name}Endpoints {\n  public static final Endpoint LIST = Endpoint.get("/api/${field}");\n\n  private ${name}Endpoints() {}\n}\n`;
    case 'service': return `package services;\n\nimport framework.ApiService;\nimport framework.Call;\nimport framework.Endpoint;\n\npublic class ${name}Service extends ApiService {\n  public Call list() { return to(Endpoint.get("/api/${field}")); }\n}\n`;
    case 'model': return `package models;\n\npublic record ${name}(Long id, String name) {}\n`;
    case 'payloads': return `package payloads;\n\nimport framework.Payload;\n\npublic final class ${name}Payloads {\n  public static Payload valid() { return Payload.empty().set("name", "Sample {{unique}}"); }\n\n  private ${name}Payloads() {}\n}\n`;
    case 'scenarios': return `[\n  {\n    "name": "valid request",\n    "kind": "positive",\n    "groups": ["functional", "regression"],\n    "status": [200],\n    "has": ["id"]\n  }\n]\n`;
    case 'csv': return 'name,value\n';
    case 'keywords': return 'test,groups,keyword,target,value\nDescribe what is checked,functional regression,send,GET /,\n,,status,200,\n';
    case 'feature': return `Feature: ${name}\n\n  @functional @regression\n  Scenario: Describe what is checked\n    When the request "GET /" is sent\n    Then the status is 200\n`;
    case 'schema': return `{\n  "type": "object",\n  "required": ["id"],\n  "properties": { "id": { "type": "integer" } }\n}\n`;
    default: return `<!DOCTYPE suite SYSTEM "https://testng.org/testng-1.0.dtd">\n<suite name="${name}" parallel="classes" thread-count="4">\n  <test name="${name}">\n    <classes>\n      <class name="tests.HomeTest"/>\n    </classes>\n  </test>\n</suite>\n`;
  }
}
export async function newJavaFile(api: Api, ui: Ui, pid: string, cucumber: boolean): Promise<string | undefined> {
  let id: string | undefined;
  await ui.form({
    title: 'New file', action: 'Create file',
    fields: [{ name: 'kind', label: 'Kind', type: 'select', options: FILE_KINDS.filter((k) => cucumber || k.value !== 'feature') }, { name: 'name', label: 'Name', hint: 'Letters and digits, such as Orders. The ending is added.' }],
    form: new FormGroup({ kind: new FormControl('test', { nonNullable: true }), name: control('', Validators.required, Validators.pattern(/^[A-Z][A-Za-z0-9]{0,59}$/)) }),
    submit: async (v) => {
      const k = FILE_KINDS.find((x) => x.value === v['kind'])!;
      const own = k.end.endsWith('.java') ? v['name'] : v['name'].replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
      id = (await api.send<{ id: string }>('POST', `projects/${pid}/automation/scripts`, { path: `${k.folder}${own}${k.end}`, content: javaStarter(k.value, v['name']) })).id;
    },
  });
  return id;
}
