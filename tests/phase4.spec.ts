import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { client, compose, signIn, sql, type Person } from './support.ts';

// A real language model on this computer. Its wording differs from run to run, so these tests check what must hold for every answer.
test.describe.configure({ mode: 'serial', timeout: 300_000 });
type Call = ReturnType<typeof client>;
const pages = {} as Record<Person, Page>;
const ids: Record<string, string> = {};
let admin: Call, senior: Call, junior: Call;
let p: string;
const SECRET = 'Hidden-Value-77';

// These tests outlast an access token, so each call takes the current one from an open page, which renews it.
test.beforeEach(({ request }) => {
  const as = (who: Person): Call => async (...call) => client(request, (await pages[who].evaluate(() => sessionStorage.getItem('access_token')))!)(...call);
  [admin, senior, junior] = [as('admin'), as('senior'), as('junior')];
});
const make = async (path: string, body: object, who: Call = senior): Promise<any> => {
  const res = await who('POST', `${p}/${path}`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};
const ended = async (id: string) => {
  await expect.poll(async () => (await senior('GET', `${p}/ai/analyses/${id}`)).body.finishedAt, { timeout: 240_000, intervals: [1500] }).not.toBeNull();
  return (await senior('GET', `${p}/ai/analyses/${id}`)).body;
};
const ask = async (body: object) => {
  const a = await ended((await make('ai/analyses', body)).id);
  expect(a.status, a.error).toBe('completed');
  return a;
};
const jobEnded = async (id: string) => {
  await expect.poll(async () => (await senior('GET', `${p}/jobs/${id}`)).body.finishedAt, { timeout: 60_000, intervals: [500] }).not.toBeNull();
  return (await senior('GET', `${p}/jobs/${id}`)).body;
};

test('set-up: a project with requirements, a map of the application, and one failed test', async ({ browser }) => {
  const open = async (who: Person) => { pages[who] = await (await browser.newContext()).newPage(); await signIn(pages[who], who); };
  await open('admin');
  for (const role of ['senior', 'junior']) await admin('POST', 'users', { email: `${role}@example.test`, displayName: `${role} tester`, role: `${role}_tester`, temporaryPassword: 'Temporary-Pass-1' });
  for (const who of ['senior', 'junior'] as const) await open(who);
  const stamp = Date.now().toString(36).slice(-7).toUpperCase();
  for (const [name, key, other] of [[`Member club ${stamp}`, `C${stamp}`, false], [`Another client ${stamp}`, `O${stamp}`, true]] as const) {
    const project = await admin('POST', 'projects', { name, key });
    expect(project.status, JSON.stringify(project.body)).toBe(201);
    ids[other ? 'other' : 'project'] = project.body.id;
  }
  p = `projects/${ids['project']}`;
  const users = (await admin('GET', 'users?pageSize=100')).body.items as { id: string; email: string }[];
  for (const user of users.filter((u) => /^(senior|junior)@/.test(u.email))) expect((await admin('PUT', `${p}/members/${user.id}`)).status).toBeLessThan(300);
  ids['env'] = (await make('environments', { name: 'Test', kind: 'testing', baseUrl: 'http://sample-site:4000', loginUrl: 'http://sample-site:4000/login', authUsername: 'sample.user', authPassword: 'S@mple "pass" 1' }, admin)).id;
  ids['login'] = (await make('requirements', {
    title: 'Member sign-in', priority: 'high', description: 'Members sign in with user name and password. After 5 wrong attempts the account is locked for 15 minutes.',
    acceptanceCriteria: '1. A valid sign-in opens the member list\n2. A wrong password shows "Wrong user name or password"\n3. A locked account shows the remaining time',
  })).id;
  ids['export'] = (await make('requirements', { title: 'Export invoices as PDF', description: 'The treasurer downloads all invoices of a month as one PDF file.' })).id;

  const map = await make('jobs/explorations', { environmentId: ids['env'], signIn: true, maxPages: 20, maxDepth: 3 });
  const approve = async (path: string, content: string, tags: string[]) => {
    const { id } = await make('automation/scripts', { path, content, tags });
    expect((await senior('PATCH', `${p}/automation/scripts/${id}`, { baseVersion: 1, status: 'approved' })).status).toBe(200);
    return id as string;
  };
  ids['smoke'] = await approve('tests/login.spec.ts', `import { test, expect } from '@playwright/test';\ntest('the sign-in page opens', async ({ page }) => {\n  await page.goto('/login');\n  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();\n});\n`, ['smoke']);
  ids['events'] = await approve('tests/events.spec.ts', `import { test, expect } from '@playwright/test';\ntest('the home page opens', async ({ page }) => {\n  await page.goto('/');\n  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();\n});\n`, ['smoke', 'regression']);
  ids['failing'] = await approve('tests/title.spec.ts', `import { test, expect } from '@playwright/test';\ntest('the home page greets members', async ({ page }) => {\n  await page.goto('/');\n  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hello members', { timeout: 2000 });\n});\n`, ['regression']);
  const run = await jobEnded((await make('jobs/runs', { environmentId: ids['env'], scriptIds: [ids['failing'], ids['smoke']] })).id);
  expect([run.status, run.failed, run.passed]).toEqual(['failed', 1, 1]);
  ids['failed'] = run.results.find((r: { status: string }) => r.status === 'failed').id;
  ids['passed'] = run.results.find((r: { status: string }) => r.status === 'passed').id;
  expect((await jobEnded(map.id)).status).toBe('passed');
});

test('the AI is local: open models, and no way out of its network', async () => {
  expect((await senior('PUT', 'ai/settings', { model: 'qwen3.5-2b' })).status).toBe(403);
  expect((await admin('PUT', 'ai/settings', { model: 'gpt-4o' })).status).toBe(400);
  expect((await admin('PUT', 'ai/settings', { model: 'qwen3.5-2b' })).status).toBe(204);
  const status = (await senior('GET', 'ai/status')).body;
  expect(status).toMatchObject({ available: true, model: 'qwen3.5-2b' });
  expect(status.models.map((m: { license: string }) => m.license)).toEqual(['Apache-2.0', 'Apache-2.0', 'Apache-2.0']);
  const inspect = (what: string, format: string) => execFileSync('docker', [what, 'inspect', format.split('|')[0]!, '--format', format.split('|')[1]!], { encoding: 'utf8' }).trim();
  expect(inspect('network', 'qorvex-acceptance_ai|{{.Internal}}')).toBe('true');
  for (const service of ['ai-engine', 'ollama']) {
    expect(inspect('container', `qorvex-acceptance-${service}-1|{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}`), `${service} is in the closed network only`).toBe('qorvex-acceptance_ai');
  }
  expect(compose('exec', '-T', 'ai-engine', 'python', '-c', `import socket\ntry:\n  socket.create_connection(("1.1.1.1", 443), 4); print("open")\nexcept OSError as e: print("closed")`)).toBe('closed');
  expect(compose('exec', '-T', 'ai-engine', 'python', '-c', `import urllib.request as u, urllib.error as e\ntry: u.urlopen("http://127.0.0.1:8000/models")\nexcept e.HTTPError as x: print(x.code)`), 'the engine needs its token').toBe('401');
});

test('test cases from a requirement: generated, edited, accepted, rejected, all on record', async () => {
  const a = await ask({ task: 'test_generation', requirementId: ids['login'], count: 3 });
  expect(a.suggestions.length).toBeGreaterThanOrEqual(1);
  expect(a.suggestions.length).toBeLessThanOrEqual(3);
  for (const s of a.suggestions) {
    expect(s.status).toBe('proposed');
    expect(s.content.title && s.content.steps.length && s.content.steps.every((x: { action: string }) => x.action)).toBeTruthy();
    expect(s.content.criteria.every((n: number) => n >= 1 && n <= 3)).toBe(true);
  }
  const before = (await senior('GET', `${p}/test-cases`)).body.total;
  expect(before, 'nothing is created before a person accepts').toBe(0);

  const first = a.suggestions[0];
  expect((await senior('PATCH', `${p}/ai/suggestions/${first.id}`, { content: { title: '' } })).status).toBe(400);
  expect((await senior('PATCH', `${p}/ai/suggestions/${first.id}`, { content: { ...first.content, title: 'Reviewed: a valid sign-in opens the member list' } })).status).toBe(204);
  const { testCaseId } = (await senior('POST', `${p}/ai/suggestions/${first.id}/decision`, { decision: 'accepted' })).body;
  const created = (await senior('GET', `${p}/test-cases/${testCaseId}`)).body;
  expect(created).toMatchObject({ title: 'Reviewed: a valid sign-in opens the member list', status: 'draft', source: 'ai' });
  expect(created.steps).toHaveLength(first.content.steps.length);
  expect(created.requirements.map((r: { id: string }) => r.id)).toEqual([ids['login']]);
  ids['case'] = testCaseId;
  expect((await senior('POST', `${p}/ai/suggestions/${first.id}/decision`, { decision: 'rejected' })).status).toBe(409);
  expect((await senior('PATCH', `${p}/ai/suggestions/${first.id}`, { content: first.content })).status).toBe(409);
  for (const s of a.suggestions.slice(1)) expect((await senior('POST', `${p}/ai/suggestions/${s.id}/decision`, { decision: 'rejected' })).status).toBe(200);
  expect((await senior('GET', `${p}/test-cases`)).body.total).toBe(1);

  const calls = (await senior('GET', `${p}/ai/analyses/${a.id}/calls`)).body;
  expect(calls[0]).toMatchObject({ model: 'qwen3.5-2b', outcome: 'completed' });
  expect(calls[0].prompt).toContain('A locked account shows the remaining time');
  expect(calls[0].responseTokens).toBeGreaterThan(20);
  expect(sql('postgres', `SELECT original->>'title' <> content->>'title' FROM ai_recommendations WHERE id = '${first.id}'`), 'what the AI wrote is kept').toBe('t');
  expect(sql('qorvex_app', 'DELETE FROM ai_execution_logs')).toContain('permission denied');
  const actions = (await admin('GET', 'audit-logs?pageSize=50')).body.items.map((x: { action: string }) => x.action);
  expect(actions).toEqual(expect.arrayContaining(['ai_analysis.requested', 'ai_suggestion.edited', 'ai_suggestion.accepted']));
});

test('a requirement review quotes only what the requirement says', async () => {
  const { output } = await ask({ task: 'requirement_analysis', requirementId: ids['login'] });
  expect(output.summary.length).toBeGreaterThan(20);
  const text = `Member sign-in Members sign in with user name and password. After 5 wrong attempts the account is locked for 15 minutes. A valid sign-in opens the member list A wrong password shows "Wrong user name or password" A locked account shows the remaining time`.toLowerCase();
  for (const a of output.ambiguities) expect(text).toContain(a.quote.toLowerCase());
});

test('a real failure is explained with evidence from the run', async () => {
  expect((await senior('POST', `${p}/ai/analyses`, { task: 'failure_analysis', resultId: ids['passed'] })).status).toBe(400);
  const a = await ask({ task: 'failure_analysis', resultId: ids['failed'] });
  const result = (await senior('GET', `${p}/jobs/${a.jobId}`)).body.results.find((r: { id: string }) => r.id === ids['failed']);
  const [call] = (await senior('GET', `${p}/ai/analyses/${a.id}/calls`)).body;
  expect(call.prompt).toContain('Hello members');
  expect(call.prompt, 'the line that failed is part of the question').toContain(`4:   await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hello members'`);
  expect(result.errorMessage).toContain('Hello members');
  const flat = (t: string) => t.replace(/^\s*[-*]\s+/gm, '').replace(/\s+/g, ' ').toLowerCase();
  for (const quote of a.output.evidence) expect(flat(call.prompt)).toContain(flat(quote));
  if (!a.output.evidence.length) expect(a.output.confidence).toBe('low');
  expect(a.output.cause.length).toBeGreaterThan(10);
});

test('a script for a test case uses the explored pages, and is only a draft', async () => {
  const a = await ask({ task: 'script_generation', testCaseId: ids['case'] });
  const [call] = (await senior('GET', `${p}/ai/analyses/${a.id}/calls`)).body;
  expect(call.prompt).toContain('/login');
  expect(call.prompt).toContain('User name');
  const [s] = a.suggestions;
  expect(s.content.path).toMatch(/^tests\/tc-1-[a-z0-9-]+\.spec\.ts$/);
  expect(s.content.code).toContain('@playwright/test');
  expect((await senior('PATCH', `${p}/ai/suggestions/${s.id}`, { content: { path: s.content.path, code: `${s.content.code}\nconst x = (;` } })).status).toBe(204);
  const refused = await senior('POST', `${p}/ai/suggestions/${s.id}/decision`, { decision: 'accepted' });
  expect(refused.status, 'broken code cannot be accepted').toBe(400);
  const code = `import { test, expect } from '@playwright/test';\n\ntest('sign in', async ({ page }) => {\n  await page.goto('/login');\n  await expect(page.getByLabel('User name')).toBeVisible();\n});\n`;
  expect((await senior('PATCH', `${p}/ai/suggestions/${s.id}`, { content: { path: 'tests/generated.spec.ts', code } })).status).toBe(204);
  const { fileId } = (await senior('POST', `${p}/ai/suggestions/${s.id}/decision`, { decision: 'accepted' })).body;
  expect((await senior('GET', `${p}/automation/scripts/${fileId}`)).body).toMatchObject({ status: 'draft', source: 'ai', content: code, testCaseId: ids['case'] });
});

test('a sentence becomes a list of tests, and nothing runs until a person starts it', async () => {
  const runs = (await senior('GET', `${p}/jobs`)).body.total;
  const { output } = await ask({ task: 'command', text: 'Run smoke testing for login and invoice export.' });
  expect(output).toMatchObject({ action: 'run_tests', kind: 'smoke' });
  expect(output.proposal.tests.map((t: { id: string }) => t.id)).toContain(ids['smoke']);
  expect(output.proposal.tests.map((t: { id: string }) => t.id), 'not a smoke test').not.toContain(ids['failing']);
  expect(output.proposal.withoutTests.join(' ').toLowerCase()).toContain('invoice');
  expect((await senior('GET', `${p}/jobs`)).body.total).toBe(runs);
});

test('search by meaning stays inside the project; similar defects are found', async () => {
  const found = (await senior('GET', `${p}/ai/search?q=${encodeURIComponent('billing documents download')}&types=requirement`)).body;
  expect(found[0]).toMatchObject({ id: ids['export'], type: 'requirement' });
  const a = await make('defects', { title: 'White page after signing in', description: 'After sign-in the page stays empty. The console says members is undefined.' });
  await make('defects', { title: 'Typing error in the footer', description: 'It says Contcat instead of Contact.' });
  const similar = (await senior('POST', `${p}/ai/similar-defects`, { text: 'Blank screen after login\nNothing is shown once I log in, console: members is undefined' })).body;
  expect(similar[0]).toMatchObject({ id: a.id });
  // Changed text is found at once, and archived projects or strangers get nothing.
  await senior('PATCH', `${p}/requirements/${ids['export']}`, { title: 'Dark colour theme', description: 'Users choose a dark theme.' });
  expect((await senior('GET', `${p}/ai/search?q=${encodeURIComponent('night mode appearance')}&types=requirement`)).body[0].id).toBe(ids['export']);
  expect((await senior('GET', `projects/${ids['other']}/ai/search?q=login`)).status).toBe(404);
  expect((await senior('POST', `projects/${ids['other']}/ai/analyses`, { task: 'assistant', text: 'hello' })).status).toBe(404);
  expect((await admin('GET', `projects/${ids['other']}/ai/search?q=login`)).body).toEqual([]);
  for (const path of ['ai/analyses', 'ai/search?q=login', 'ai/risk-selection']) expect((await junior('GET', `${p}/${path}`)).status).toBe(403);
  const seniorId = sql('postgres', `SELECT id FROM users WHERE email = 'senior@example.test'`);
  const juniorId = sql('postgres', `SELECT id FROM users WHERE email = 'junior@example.test'`);
  const rows = (user: string) => sql('qorvex_app', `BEGIN; SET LOCAL app.user_id = '${user}'; SELECT count(*) > 0 FROM ai_embeddings; SELECT count(*) FROM ai_analysis WHERE project_id = '${ids['other']}'; COMMIT;`);
  expect(rows(seniorId)).toBe('t\n0');
  expect(rows(juniorId), 'the database refuses too').toBe('f\n0');
});

test('what to test first is computed from records', async () => {
  const add = async (title: string, priority: string) => {
    const { id } = await make('test-cases', { title, priority, steps: [{ action: 'Do it', expectedResult: 'Done' }], requirementIds: [ids['login']] });
    expect((await senior('PATCH', `${p}/test-cases/${id}`, { status: 'approved' })).status).toBe(204);
    return id as string;
  };
  const [bad, fresh] = [await add('Fails today', 'critical'), await add('Never run before', 'low')];
  const me = sql('postgres', `SELECT id FROM users WHERE email = 'senior@example.test'`);
  const execution = await make('executions', { testCaseIds: [bad], assignedTo: me });
  const id = execution.ids?.[0] ?? execution.id ?? (await senior('GET', `${p}/executions`)).body.items[0].id;
  sql('postgres', `UPDATE test_executions SET status = 'failed', executed_by = '${me}', started_at = now(), finished_at = now() WHERE id = '${id}'`);
  await make('defects', { title: 'Found by it', severity: 'high', executionId: id });
  const ranked = (await senior('GET', `${p}/ai/risk-selection`)).body;
  expect(ranked.map((c: { id: string; score: number }) => [c.id, c.score])).toEqual([[bad, 85], [fresh, 25]]);
  expect(ranked[0].reasons.map((r: { text: string }) => r.text)).toEqual(['Failed in its last run', 'Priority critical', '1 open defect, the worst is high']);
  await senior('PATCH', `${p}/requirements/${ids['login']}`, { priority: 'critical' });
  expect((await senior('GET', `${p}/ai/risk-selection`)).body[0]).toMatchObject({ id: bad, score: 110 });
});

test('secrets never reach the model or its records', async () => {
  const a = await ask({ task: 'assistant', text: 'What does this test do? Answer in one sentence.', path: 'tests/x.spec.ts', code: `await page.getByLabel('Password').fill('${SECRET}');\nawait page.getByRole('button', { name: 'Sign in' }).click();` });
  expect(a.output.answer.length).toBeGreaterThan(5);
  const [call] = (await senior('GET', `${p}/ai/analyses/${a.id}/calls`)).body;
  expect(call.prompt).toContain('HIDDEN_1');
  expect(sql('postgres', `SELECT count(*) FROM ai_analysis a LEFT JOIN ai_execution_logs l ON l.analysis_id = a.id WHERE a.request::text LIKE '%${SECRET}%' OR l.prompt LIKE '%${SECRET}%'`)).toBe('0');
  expect(compose('logs', 'ai-engine', 'ollama', 'backend')).not.toContain(SECRET);
});

test('requests can be cancelled, and the platform works without the AI', async () => {
  const running = (await make('ai/analyses', { task: 'test_generation', requirementId: ids['login'], count: 15 })).id;
  const waiting = (await make('ai/analyses', { task: 'assistant', text: 'Say hello' })).id;
  await expect.poll(async () => (await senior('GET', `${p}/ai/analyses/${running}`)).body.progress, { timeout: 60_000 }).toContain('Writing test cases');
  for (const id of [waiting, running]) expect((await senior('POST', `${p}/ai/analyses/${id}/cancel`)).status).toBe(204);
  expect((await ended(waiting)).status).toBe('cancelled');
  const stopped = await ended(running);
  expect([stopped.status, stopped.suggestions.length]).toEqual(['cancelled', 0]);
  compose('stop', 'ai-engine');
  try {
    expect((await senior('GET', 'ai/status')).body).toMatchObject({ available: false, reason: expect.stringContaining('does not answer') });
    expect((await senior('POST', `${p}/ai/analyses`, { task: 'assistant', text: 'hello' })).status).toBe(503);
    expect((await senior('GET', `${p}/requirements`)).status).toBe(200);
  } finally { compose('start', 'ai-engine'); }
  await expect.poll(async () => (await senior('GET', 'ai/status')).body.available, { timeout: 60_000 }).toBe(true);
});

test('in the dashboard: review a generated case, run what a sentence means, plan by risk', async ({ page }) => {
  await signIn(page, 'senior');
  await page.goto(`/p/${ids['project']}/requirements/${ids['login']}`);
  await page.getByRole('button', { name: 'Generate test cases' }).click();
  await page.getByRole('combobox', { name: 'Number of test cases' }).click();
  await page.getByRole('option', { name: '3', exact: true }).click();
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Test cases for REQ-1' })).toBeVisible();
  await expect(page.getByText(/Writing test cases/)).toBeVisible({ timeout: 60_000 });
  const accept = page.getByRole('button', { name: 'Accept as draft test case' }).first();
  await expect(accept).toBeVisible({ timeout: 200_000 });
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await page.getByLabel('Title').fill('Reviewed in the dashboard');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Reviewed in the dashboard' })).toBeVisible();
  await accept.click();
  await page.getByRole('link', { name: /^Open TC-/ }).click();
  await expect(page.getByRole('heading', { name: /Reviewed in the dashboard/ })).toBeVisible();
  await expect(page.getByText('Draft, suggested by AI')).toBeVisible();

  await page.getByRole('link', { name: 'AI Intelligence' }).click();
  await page.getByLabel('Your request').fill('Run the smoke tests for login');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.getByRole('button', { name: /^Run (this test|these)/ }).click({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page.getByRole('heading', { name: /^JOB-\d+ tests\/login\.spec\.ts/ })).toBeVisible();

  await page.getByRole('link', { name: 'AI Intelligence' }).click();
  await page.getByRole('link', { name: 'What to test first' }).click();
  await page.getByRole('checkbox', { name: 'Select Fails today' }).check();
  await page.getByRole('button', { name: 'Create test plan with 1' }).click();
  await page.getByRole('button', { name: 'Create plan' }).click();
  await expect(page.getByRole('heading', { name: /Risk-based regression/ })).toBeVisible();
});
