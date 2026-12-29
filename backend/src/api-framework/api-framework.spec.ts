import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filesOf, type DraftScenario } from './ai.js';
import { readProject, SUITES, type SourceFile } from './checks.js';
import { adviceOf, coverageOf, type EndpointView } from './coverage.js';
import { generate, JAVA, RESOURCES } from './generate.js';
import { readJava } from './java-source.js';
import { readOpenApi } from './openapi.js';
import { runSuite } from './run.js';
import { answerSchema, recommend, valueOf } from './scenarios.js';
import { templateFiles } from './templates.js';

const DOCUMENT = `
openapi: 3.0.3
info: { title: Shop, version: '2' }
servers: [{ url: https://shop.example.com/v1/ }]
security: [{ key: [] }]
paths:
  /orders:
    post:
      tags: [Orders]
      summary: Create an order
      requestBody: { $ref: '#/components/requestBodies/Order' }
      responses: { 201: { description: ok, content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } }, 400: { description: wrong } }
  /orders/{id}:
    parameters: [{ name: id, in: path, required: true, schema: { type: integer } }]
    get: { tags: [Orders], summary: Read an order, responses: { 200: { description: ok, content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } }, 404: { description: none } } }
    delete: { tags: [Orders], summary: Delete an order, responses: { 204: { description: gone } } }
  /reports/{year}: { get: { responses: { default: { description: any } } } }
  /open: { get: { security: [], responses: { 200: { description: ok } } } }
components:
  requestBodies: { Order: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } } }
  schemas:
    Order:
      type: object
      required: [name, class]
      properties:
        id: { type: integer, readOnly: true }
        name: { type: string, minLength: 2, maxLength: 60 }
        class: { type: string, enum: [a, b] }
        price: { type: number, minimum: 0, exclusiveMinimum: true, nullable: true }
        parent: { $ref: '#/components/schemas/Order' }
`;
const document = readOpenApi(DOCUMENT);
const at = (key: string) => document.endpoints.find((e) => `${e.method} ${e.path}` === key)!;
const project = (cucumber = true): SourceFile[] => [...templateFiles({ cucumber, threads: 2 })].map(([path, content]) => ({ path, content }));
const says = (path: string, content: string) => readProject([{ path, content }]).problems.map((p) => `${p.kind}: ${p.message}`);

test('an OpenAPI document becomes endpoints that stand on their own', () => {
  assert.equal(document.prefix, '/v1');
  assert.deepEqual(document.endpoints.map((e) => `${e.method} ${e.path} ${e.area} ${e.secured}`), ['POST /v1/orders Orders true', 'GET /v1/orders/{id} Orders true', 'DELETE /v1/orders/{id} Orders true', 'GET /v1/reports/{year} reports true', 'GET /v1/open open false']);
  const schema = at('POST /v1/orders').definition.body!.schema;
  assert.deepEqual(schema['properties'].parent, {}, 'a schema that contains itself ends');
  assert.deepEqual([schema['properties'].price.exclusiveMinimum, schema['properties'].price.minimum, schema['properties'].price.type], [0, undefined, ['number', 'null']]);
  assert.throws(() => readOpenApi('{"a": 1}'), /not an OpenAPI document/);
  assert.throws(() => readOpenApi(DOCUMENT.replaceAll("'#/components/schemas/Order'", "'other.yaml#/Order'")), /refers to another file/);
  assert.throws(() => readOpenApi('a: [1'), /neither valid JSON nor YAML/);
});

test('an answer may use an address of a test environment', () => {
  assert.deepEqual(answerSchema({ type: 'object', properties: { email: { type: 'string', format: 'email' } } }), { type: 'object', properties: { email: { type: 'string', pattern: '^[^@\\s]+@[^@\\s]+$' } } });
});
test('payloads and scenarios follow the rules of the document', () => {
  const post = at('POST /v1/orders');
  assert.deepEqual(valueOf(post.definition.body!.schema), { name: 'Sample {{unique}}', class: 'a', price: 1 });
  const { scenarios } = recommend(post, document.endpoints);
  const names = scenarios.map((s) => s.name);
  for (const wanted of ['valid request', 'without sign-in', 'without name', 'without class', 'name shorter than 2', 'name longer than 60', 'class is not an allowed value', 'price is not a number']) assert.ok(names.includes(wanted), wanted);
  assert.deepEqual(scenarios.find((s) => s.name === 'without name')!.status, [400]);
  const read = recommend(at('GET /v1/orders/{id}'), document.endpoints).scenarios;
  assert.deepEqual(read[0]!.before!.map((b) => [b.endpoint, b.save]), [['POST /v1/orders', { id: 'id' }]]);
  assert.deepEqual(read.find((s) => s.name.startsWith('something'))!.path, { id: '999999999' });
  // Without protection these would delete a record, so it must be one that the test made.
  for (const s of recommend(at('DELETE /v1/orders/{id}'), document.endpoints).scenarios.filter((x) => x.auth)) assert.deepEqual([s.path, s.before?.length], [{ id: '{{id}}' }, 1]);
  const report = recommend(at('GET /v1/reports/{year}'), document.endpoints);
  assert.ok(!report.scenarios.some((s) => s.kind === 'positive') && report.notes.some((n) => n.includes('{year}')), 'a value that nobody knows is not invented');
});

test('generated files follow the conventions and use names that Java allows', () => {
  const { files } = generate(document.endpoints, document.endpoints);
  const { problems, inventory } = readProject([...project(), ...files]);
  // The document says nothing about the answer of /open, so only its status can be checked, and that is said.
  assert.deepEqual(problems.map((p) => [p.path.split('/').at(-1), p.kind]), [['get-v1-open.json', 'assertion']]);
  assert.equal(new Set(files.map((f) => f.path.toLowerCase())).size, files.length);
  assert.match(files.find((f) => f.path.endsWith('CreateAnOrderRequest.java'))!.content, /@JsonProperty\("class"\) String classValue/);
  assert.ok(inventory.endpoints.some((e) => e.method === 'DELETE' && e.path === '/v1/orders/{id}'));
  assert.ok(inventory.tests.some((t) => t.className === 'tests.OrdersTest' && t.title === 'Create an order' && t.groups.includes('negative')));
});

test('a text of the document cannot leave the Java code it is written into', () => {
  const wicked = readOpenApi(JSON.stringify({ openapi: '3.1.0', paths: { '/a"); evil(); //': { get: { tags: ['../../x'], summary: '*/ static { evil(); } /* "+evil()+" \\u0022', responses: { 200: { description: '' } } } } } }));
  for (const f of generate(wicked.endpoints, wicked.endpoints).files) {
    assert.match(f.path, /^api\/src\/test\/(?:java|resources)\/[A-Za-z0-9_\/-]+\.(?:java|json)$/);
    if (f.path.endsWith('.java')) assert.doesNotMatch(readJava(f.content).code, /evil/);
  }
});

test('the templates follow the conventions, with and without Cucumber', () => {
  for (const cucumber of [true, false]) {
    const files = project(cucumber);
    assert.deepEqual(readProject(files).problems, []);
    assert.equal(files.some((f) => f.content.includes('io.cucumber')), cucumber);
    assert.ok(!files.some((f) => f.path.endsWith('dependencies.xml') || f.content.includes('<!-- bdd -->')));
    for (const s of ['all', ...SUITES]) assert.match(files.find((f) => f.path === `api/suites/${s}.xml`)!.content, /thread-count="2"/);
  }
});

const TEST = `package tests;\nimport framework.*;\nimport org.testng.annotations.*;\npublic class ATest extends ApiTest {\n  // @Test in a comment\n  String s = "@Test public void no() {";\n  @Test(description = "One \\"x\\"", groups = {"smoke", "regression"})\n  public void one() { BODY }\n}\n`;
test('missing assertions and broken conventions are found', () => {
  const body = (b: string) => says(`${JAVA}tests/ATest.java`, TEST.replace('BODY', b));
  assert.deepEqual(readJava(TEST).tests.map((t) => [t.method, t.title, t.groups, t.line]), [['one', 'One "x"', ['smoke', 'regression'], 7]]);
  assert.deepEqual(body('call().send().status(200).field("a", 1);'), []);
  assert.deepEqual(body('call().send().status(204);'), []);
  assert.match(body('call().send().status(200);')[0]!, /assertion: .*checks only the status/);
  assert.match(body('call().send();')[0]!, /assertion: .*does not check the status/);
  assert.match(body('int a = 1;')[0]!, /assertion: .*checks nothing/);
  assert.match(body('call("https://shop.example.org.evil.com/a").send().status(200).has("a");')[0]!, /fixed address/);
  assert.match(body('call().header("Authorization", "Bearer abcdefgh12345").send().status(200).has("a");')[0]!, /token in the code/);
  assert.match(body('Thread.sleep(5); call().send().status(200).has("a");')[0]!, /fixed time/);
  assert.match(says(`${JAVA}tests/BTest.java`, TEST.replace('BODY', 'call().send().status(200).has("a");'))[0]!, /named BTest/);
  assert.match(says(`${RESOURCES}data/a.json`, '[{"name":"x","kind":"positive","groups":["smoke"],"status":[200]}]')[0]!, /assertion: "x" checks only the status/);
  assert.match(says(`${RESOURCES}keywords/a.csv`, 'test,groups,keyword,target,value\nA,smoke,send,GET /a,\n')[0]!, /assertion: "A" sends a request/);
  assert.match(says(`${RESOURCES}config/environments.json`, '{"default":{"password":"x1"}}')[0]!, /looks like a secret/);
});

test('a run starts exactly the chosen classes', () => {
  const xml = runSuite({ files: [{ id: 'a', path: `${JAVA}tests/shop/ATest.java`, version: 1, run: true }, { id: 'b', path: `${JAVA}services/B.java`, version: 1, run: false }], suite: 'smoke', suiteFile: null, threads: 3, readOnly: true });
  assert.deepEqual([...xml.matchAll(/<class name="([^"]+)"/g)].map((m) => m[1]), ['tests.shop.ATest']);
  assert.match(xml, /<include name="smoke"\/>/);
});

test('coverage and advice come from what was really called', () => {
  const view = (v: Partial<EndpointView>): EndpointView => ({ id: null, method: 'GET', path: '/a', name: '', area: 'a', secured: null, source: 'openapi', documented: [], seen: [], tests: [], calls: 0, averageMs: null, p95Ms: null, lastStatus: null, lastAt: null, changedAt: null, ...v });
  const all = [view({ documented: [200, 404], seen: [{ status: 200, count: 2 }], calls: 2, tests: [{ id: 't', path: 'x' }], lastAt: new Date(1), changedAt: new Date(2) }), view({ path: '/b', documented: [200] }), view({ path: '/c', source: 'calls', calls: 1 })];
  assert.deepEqual(coverageOf(all), { endpoints: 2, called: 1, statuses: 3, seenStatuses: 1 });
  assert.deepEqual(adviceOf(all, []).map((a) => [a.kind, a.endpoints, a.scriptIds]), [['changed', ['GET /a'], ['t']], ['untested', ['GET /b'], []], ['unseen', ['GET /a: 404'], []]]);
});

test('scenarios of the model become data, and the class around them follows the conventions', () => {
  const draft: DraftScenario = { endpoint: 2, name: 'order "7"', kind: 'negative', signed_in: false, path: [{ name: 'id', value: '7' }], query: [], body: null, status: 401, expect: [], criteria: [] };
  const made = filesOf('API scenarios for REQ-4 Orders are private', [draft], document.endpoints, new Set([`${JAVA}tests/Req4OrdersArePrivateTest.java`.toLowerCase()]));
  assert.equal(made.path, `${JAVA}tests/Req4OrdersArePrivate2Test.java`);
  assert.deepEqual(readProject([{ path: made.path, content: made.code }, ...made.files.map((f) => ({ path: f.path, content: f.code }))]).problems, []);
  assert.deepEqual(JSON.parse(made.files[0]!.code)[0], { name: 'order "7"', kind: 'negative', groups: ['negative', 'regression'], auth: 'none', path: { id: '7' }, status: [401] });
});
