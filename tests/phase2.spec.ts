import { expect, test } from '@playwright/test';
import { client, compose, signIn, sql } from './support.ts';

// Runs after phase1.spec.ts on the same installation, which has a senior and a junior tester.
test.describe.configure({ mode: 'serial' });
type Call = ReturnType<typeof client>;
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
let admin: Call, senior: Call, junior: Call;
let p: string; // path of the test project
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const png = { name: 'பிழை shot.png', mimeType: 'image/png', buffer: PNG };

test.beforeEach(({ request }) => {
  admin = client(request, tokens['admin']!);
  senior = client(request, tokens['senior']!);
  junior = client(request, tokens['junior']!);
});

test('set-up: a project with a senior and a junior member', async ({ browser, request }) => {
  await Promise.all((['admin', 'senior', 'junior'] as const).map(async (person) => {
    const context = await browser.newContext();
    tokens[person] = await signIn(await context.newPage(), person);
    await context.close();
  }));
  admin = client(request, tokens['admin']!);
  ids['project'] = (await admin('POST', 'projects', { key: 'SHOP', name: 'Test shop' })).body.id;
  p = `projects/${ids['project']}`;
  for (const u of (await admin('GET', 'users?pageSize=100')).body.items) ids[u.email.split('@')[0]] = u.id;
  for (const person of ['senior', 'junior']) expect((await admin('PUT', `${p}/members/${ids[person]}`)).status).toBe(204);
  ids['env'] = (await admin('POST', `${p}/environments`, { name: 'QA', kind: 'testing', baseUrl: 'http://localhost:4200' })).body.id;
});

test('requirements: create, version, import', async () => {
  const created = await senior('POST', `${p}/requirements`, { title: 'A customer can sign in', priority: 'high' });
  expect(created.body.number).toBe(1);
  ids['req'] = created.body.id;
  expect((await senior('PATCH', `${p}/requirements/${ids['req']}`, { acceptanceCriteria: 'Wrong password is refused', status: 'approved' })).status).toBe(204);
  const detail = (await senior('GET', `${p}/requirements/${ids['req']}`)).body;
  expect(detail.version).toBe(2);
  expect(detail.versions.map((v: { acceptanceCriteria: string }) => v.acceptanceCriteria)).toEqual(['Wrong password is refused', '']);
  const csv = (text: string) => ({ name: 'r.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
  const bad = await senior('POST', `${p}/requirements/import`, undefined, csv('Title,Priority\nGood,low\n,urgent\n'));
  expect(bad.status).toBe(400);
  expect(bad.body.errors).toEqual(['Row 3: Title must have 1 to 300 characters', 'Row 3: Priority must be low, medium, high, critical']);
  expect((await senior('GET', `${p}/requirements`)).body.total).toBe(1); // nothing was imported
  expect((await senior('POST', `${p}/requirements/import`, undefined, csv('Title,Description\nCheckout,"Pay, then receipt"\n'))).body).toEqual({ imported: 1 });
});

test('test cases: create with steps, approve, export, import', async () => {
  ids['suite'] = (await senior('POST', `${p}/test-suites`, { name: 'Login' })).body.id;
  const res = await senior('POST', `${p}/test-cases`, {
    title: 'Sign in with a valid account', suiteId: ids['suite'], tags: ['smoke'], priority: 'critical', requirementIds: [ids['req']],
    steps: [{ action: 'Open the login page', expectedResult: 'The form is shown' }, { action: 'Submit valid credentials', expectedResult: '=Home opens' }],
  });
  expect(res.status).toBe(201);
  ids['case'] = res.body.id;
  expect((await senior('POST', `${p}/executions`, { testCaseIds: [ids['case']] })).body.detail).toContain('Approve these test cases first: TC-1');
  expect((await senior('PATCH', `${p}/test-cases/${ids['case']}`, { status: 'approved' })).status).toBe(204);
  for (const format of ['csv', 'xlsx']) {
    const file = await senior('GET', `${p}/test-cases/export?status=approved&format=${format}`);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain(`SHOP-test-cases.${format}`);
    if (format === 'csv') expect(file.raw.toString()).toContain("'=Home opens");
    const back = await senior('POST', `${p}/test-cases/import`, undefined, { name: `c.${format}`, mimeType: 'application/octet-stream', buffer: file.raw });
    expect(back.body).toEqual({ imported: 1 });
  }
  const copies = (await senior('GET', `${p}/test-cases?status=draft`)).body.items;
  expect(copies).toHaveLength(2);
  for (const copy of copies) {
    const detail = (await senior('GET', `${p}/test-cases/${copy.id}`)).body;
    expect(detail).toMatchObject({ source: 'import', suiteName: 'Login', tags: ['smoke'], priority: 'critical' });
    expect(detail.steps.map((s: { expectedResult: string }) => s.expectedResult)).toEqual(['The form is shown', '=Home opens']);
  }
});

test('a plan assigns runs to the junior tester, who sees only those', async () => {
  const other = await senior('POST', `${p}/test-cases`, { title: 'Not assigned' });
  await senior('PATCH', `${p}/test-cases/${other.body.id}`, { status: 'approved' });
  const plan = await senior('POST', `${p}/test-plans`, { name: 'Smoke', kind: 'smoke', environmentId: ids['env'], testCaseIds: [ids['case']] });
  expect(plan.status).toBe(201);
  const run = await senior('POST', `${p}/executions`, { testPlanId: plan.body.id, assignedTo: ids['junior'] });
  expect(run.body.created).toBe(1);
  ids['run'] = run.body.ids[0];
  ids['seniorRun'] = (await senior('POST', `${p}/executions`, { testCaseIds: [other.body.id], assignedTo: ids['senior'] })).body.ids[0];
  expect((await senior('POST', `${p}/executions`, { testCaseIds: [other.body.id], assignedTo: ids['weak'] })).status).toBe(400); // not a member

  expect((await junior('GET', `${p}/executions`)).body.items.map((e: { id: string }) => e.id)).toEqual([ids['run']]);
  expect((await junior('GET', `${p}/test-cases`)).body.items.map((c: { title: string }) => c.title)).toEqual(['Sign in with a valid account']);
  expect((await junior('GET', `${p}/executions/${ids['seniorRun']}`)).status).toBe(404);
  for (const [method, path, body] of [
    ['GET', 'requirements'], ['GET', 'test-plans'], ['POST', 'test-cases', { title: 'x' }], ['POST', 'executions', { testCaseIds: [ids['case']] }],
    ['PATCH', `test-cases/${ids['case']}`, { title: 'x' }], ['GET', 'reports/coverage?format=json'],
  ] as const) expect((await junior(method, `${p}/${path}`, body)).status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
  expect((await junior('PATCH', `${p}/executions/${ids['seniorRun']}/steps/1`, { status: 'passed' })).status).toBe(404);
});

test('manual execution: honest results, evidence, and no edits afterwards', async () => {
  const run = `${p}/executions/${ids['run']}`;
  expect((await junior('PATCH', `${run}/steps/1`, { status: 'passed' })).status).toBe(204);
  expect((await junior('POST', `${run}/finish`, { status: 'passed' })).body.detail).toContain('every step');
  expect((await junior('PATCH', `${run}/steps/2`, { status: 'failed' })).status).toBe(400); // needs an actual result
  expect((await junior('PATCH', `${run}/steps/2`, { status: 'failed', actualResult: 'Error 500' })).status).toBe(204);

  const uploaded = await junior('POST', `${p}/evidence?executionId=${ids['run']}&stepPosition=2`, undefined, png);
  expect(uploaded.status).toBe(201);
  ids['evidence'] = uploaded.body.id;
  const listed = (await senior('GET', `${p}/evidence?executionId=${ids['run']}`)).body;
  expect(listed).toMatchObject([{ fileName: png.name, stepPosition: 2, uploadedBy: 'Test junior', sizeBytes: PNG.length }]);
  const content = await senior('GET', `${p}/evidence/${ids['evidence']}/content`);
  expect(content.raw.equals(PNG)).toBe(true);
  expect(content.headers['content-type']).toBe('image/png');
  expect((await junior('POST', `${p}/evidence?executionId=${ids['run']}`, undefined, { ...png, name: 'x.html' })).status).toBe(400);
  expect((await junior('POST', `${p}/evidence?executionId=${ids['run']}`, undefined, { ...png, buffer: Buffer.from('<script>') })).status).toBe(400);
  expect((await junior('POST', `${p}/evidence?executionId=${ids['seniorRun']}`, undefined, png)).status).toBe(404);
  expect(compose('exec', '-T', 'backend', 'sh', '-c', 'find /data/evidence -type f | wc -l; ls /tmp/qorvex-uploads | wc -l').split(/\s+/)).toEqual(['1', '0']);

  expect((await junior('POST', `${run}/finish`, { status: 'passed', browserDevice: 'Chrome 140' })).body).toEqual({ status: 'failed' });
  expect((await junior('PATCH', `${run}/steps/2`, { status: 'passed' })).status).toBe(409);
  expect((await junior('POST', `${run}/finish`, {})).status).toBe(409);
  // Not even the database owner can turn a failure into a pass.
  expect(sql('postgres', `UPDATE test_executions SET status = 'passed' WHERE id = '${ids['run']}'`)).toContain('cannot be changed');
});

test('defect, resolution and retest: the retest result settles the defect', async () => {
  const d = await junior('POST', `${p}/defects`, { title: 'Login gives error 500', severity: 'critical', executionId: ids['run'], actualResult: 'Error 500' });
  expect(d.status).toBe(201);
  ids['defect'] = d.body.id;
  const path = `${p}/defects/${ids['defect']}`;
  expect((await junior('GET', path)).body).toMatchObject({ status: 'open', environmentName: 'QA', reportedBy: 'Test junior', executions: [{ relation: 'found_by' }] });
  expect((await junior('POST', `${path}/comments`, { body: 'Happens every time' })).status).toBe(201);
  expect((await junior('POST', `${p}/evidence?defectId=${ids['defect']}`, undefined, png)).status).toBe(201);
  expect((await junior('PATCH', path, { status: 'closed' })).status).toBe(403);
  expect((await senior('PATCH', path, { status: 'closed' })).status).toBe(409); // not from open
  expect((await senior('POST', `${path}/retest`, {})).status).toBe(409);
  expect((await senior('PATCH', path, { status: 'resolved' })).status).toBe(400); // needs a resolution

  for (const [result, expected] of [['failed', 'reopened'], ['passed', 'closed']] as const) {
    expect((await senior('PATCH', path, { status: 'resolved', resolution: 'Fixed the query' })).status).toBe(204);
    const retest = (await senior('POST', `${path}/retest`, {})).body.executionId;
    expect((await senior('GET', path)).body.status).toBe('retest');
    expect((await senior('GET', `${p}/executions/${ids['run']}`)).body.status).toBe('retest_required');
    for (const step of [1, 2]) await junior('PATCH', `${p}/executions/${retest}/steps/${step}`, { status: result, actualResult: 'seen' });
    expect((await junior('POST', `${p}/executions/${retest}/finish`, {})).body.status).toBe(result);
    expect((await senior('GET', path)).body.status).toBe(expected);
  }
});

test('reports match the records, in every format', async () => {
  const report = (await senior('GET', `${p}/reports/execution?format=json`)).body;
  const summary = Object.fromEntries(report.summary.map((s: { label: string; value: unknown }) => [s.label, s.value]));
  const inDb = (status: string) => Number(sql('postgres', `SELECT count(*) FROM test_executions WHERE project_id = '${ids['project']}' AND status = '${status}'`));
  expect(summary).toEqual({
    'Test runs': 4, 'Passed': inDb('passed'), 'Failed': inDb('failed'), 'Failed, retest required': inDb('retest_required'), 'Blocked': 0, 'Skipped': 0,
    'Not run': inDb('not_run'), 'Pass rate of finished runs': '33.3%',
  });
  expect(summary).toMatchObject({ 'Passed': 1, 'Failed': 1, 'Failed, retest required': 1, 'Not run': 1 });
  expect((await senior('GET', `${p}/reports/retest?format=json`)).body.rows).toHaveLength(2);
  expect((await senior('GET', `${p}/reports/execution?format=json&to=2020-01-01`)).body.rows).toHaveLength(0);
  const coverage = (await senior('GET', `${p}/reports/coverage?format=json`)).body;
  expect(coverage.rows).toEqual([['REQ-1', 'A customer can sign in', 'high', 'approved', 1, 1, 0, 0], ['REQ-2', 'Checkout', 'medium', 'draft', 0, 0, 0, 0]]);
  expect((await senior('GET', `${p}/reports/defects?format=html`)).raw.toString()).toContain('Login gives error 500');
  expect((await senior('GET', `${p}/reports/execution?format=xlsx`)).raw.subarray(0, 2).toString()).toBe('PK');
  expect((await senior('GET', `${p}/reports/execution?format=csv`)).raw.toString()).toContain('RUN-1');
  const own = (await junior('GET', `${p}/reports/execution?format=json`)).body;
  expect(own.rows).toHaveLength(3);
  expect(own.scope).toContain('Only tests assigned to you');
});

test('nothing crosses projects, and archived projects are read-only', async () => {
  const other = (await admin('POST', 'projects', { key: 'OTHER', name: 'Other' })).body.id;
  const foreign = `projects/${other}`;
  for (const [kind, id] of [['requirements', 'req'], ['test-cases', 'case'], ['executions', 'run'], ['defects', 'defect']]) {
    expect((await admin('GET', `${foreign}/${kind}/${ids[id!]}`)).status, kind).toBe(404);
    expect((await senior('GET', `${foreign}/${kind}`)).status, kind).toBe(404);
  }
  expect((await admin('GET', `${foreign}/evidence/${ids['evidence']}/content`)).status).toBe(404);
  expect((await admin('POST', `${foreign}/test-cases`, { title: 'x', requirementIds: [ids['req']] })).status).toBe(400);
  expect(sql('postgres', `UPDATE requirement_test_cases SET project_id = '${other}'`)).toContain('foreign key');
  const as = (person: string, query: string) => sql('qorvex_app', `BEGIN; SET LOCAL app.user_id = '${ids[person]}'; ${query}; ROLLBACK`);
  for (const table of ['requirements', 'requirement_versions', 'test_plan_cases', 'requirement_test_cases']) expect(as('junior', `SELECT count(*) FROM ${table}`), table).toBe('0');
  expect(as('weak', 'SELECT (SELECT count(*) FROM test_cases) + (SELECT count(*) FROM test_executions) + (SELECT count(*) FROM defects) + (SELECT count(*) FROM test_evidence)')).toBe('0');
  expect(as('junior', `UPDATE test_executions SET assigned_to = '${ids['junior']}' WHERE id = '${ids['seniorRun']}' RETURNING 'changed'`)).toBe('');
  expect(as('junior', `INSERT INTO defects (project_id, title, reported_by) VALUES ('${ids['project']}', 'x', '${ids['senior']}')`)).toContain('row-level security');
  await admin('PATCH', foreign, { status: 'archived' });
  expect((await admin('POST', `${foreign}/requirements`, { title: 'x' })).status).toBe(409);
});

test('every table with project data has row-level security', () => {
  expect(sql('postgres', `SELECT string_agg(relname, ',') FROM pg_class c JOIN pg_namespace n ON n.oid = relnamespace
    WHERE nspname = 'public' AND relkind = 'r' AND NOT relrowsecurity AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c.oid AND attname = 'project_id')`)).toBe('');
});
