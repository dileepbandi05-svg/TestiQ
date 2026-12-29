import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syntaxErrors } from '../ai/script-check.js';
import { conventionProblems, inventory, problemsOfChange, type SourceFile } from './conventions.js';
import { writePageObject } from './page-object.js';
import { APPROACHES, dependencies, templateFiles } from './templates.js';

const files = (approach = 'hybrid', bdd = true): SourceFile[] => [...templateFiles({ approach, bdd, reports: [] })].map(([path, content]) => ({ path, content }));
const LOGIN: SourceFile[] = [
  { path: 'locators/login.locators.ts', content: `import { locators } from '../framework/locators';\nexport const loginLocators = locators({ user: (page) => page.getByLabel('Username'), row: (page, name) => page.getByRole('row', { name }) });\n` },
  { path: 'pages/login.page.ts', content: `import { BasePage } from '../framework/base-page';\nimport { loginLocators } from '../locators/login.locators';\nexport class LoginPage extends BasePage {\n  readonly path = '/login';\n  async enterUser(value: string): Promise<void> { await this.actions.type(this.find(loginLocators.user), value); }\n  private hidden(): void {}\n}\n` },
];
const project = [...files(), ...LOGIN];
const spec = (body: string, top = ''): SourceFile => ({ path: 'tests/a.spec.ts', content: `import { test } from '../fixtures/test';\nimport { LoginPage } from '../pages/login.page';\n${top}\ntest('a', async ({ on, page, api }) => {\n  const login = await on(LoginPage).open();\n  ${body}\n});\n` });
const says = (file: SourceFile) => problemsOfChange([file], project).map((p) => p.message);

test('every approach comes with files that follow the conventions', () => {
  for (const approach of APPROACHES) for (const bdd of approach === 'plain' ? [false] : [false, true]) {
    const all = files(approach, bdd);
    assert.equal(all.length > 0, approach !== 'plain');
    assert.deepEqual(all.flatMap((f) => conventionProblems(f, inventory(all))), [], `${approach} ${bdd}`);
    for (const f of all) assert.deepEqual(f.path.endsWith('.ts') ? syntaxErrors(f.content) : [], []);
    assert.equal(all.some((f) => f.path === 'framework/bdd.ts'), bdd, 'Cucumber only where it was chosen');
    assert.equal(all.some((f) => f.path.startsWith('keywords/')), ['keyword_driven', 'hybrid'].includes(approach));
  }
  assert.deepEqual(dependencies({ approach: 'hybrid', bdd: false, reports: ['html'] }), {});
});

test('the inventory lists what can be used again', () => {
  const all = inventory(project);
  assert.deepEqual(all.pages.find((p) => p.name === 'LoginPage'), { name: 'LoginPage', base: 'BasePage', path: 'pages/login.page.ts', route: '/login', methods: [{ name: 'enterUser', parameters: 'value: string' }] });
  assert.deepEqual(all.locators.filter((l) => l.group === 'loginLocators').map((l) => [l.name, l.locator, l.parameters]), [['user', 'getByLabel("Username")', 0], ['row', 'getByRole("row",{name})', 1]]);
  assert.deepEqual(all.data.find((d) => d.path === 'data/pages.csv')?.fields, ['name', 'path']);
  assert.deepEqual(all.steps.length, 2);
});

test('a test that follows the conventions has no problems', () => {
  assert.deepEqual(says(spec(`await login.enterUser('{{username}}');\n  await login.isOpen();`)), []);
  assert.deepEqual(says(spec(`for (const row of csv('data/pages.csv')) await login.enterUser(row.name!);`, `import { csv } from '../framework/data';`)), []);
});

test('each way around the framework is found', () => {
  const cases: [string, RegExp, string?][] = [
    [`await login.enterUser('Asha');`, /Test data belongs into the folder data.*'Asha'/], [`await on(LoginPage).enterUser('Asha');`, /Test data belongs/], [`await api.post('/api/members', { name: 'Asha' });`, /Test data belongs/],
    [`await page.getByLabel('x').isVisible();`, /only in the folder locators/], [`await page.goto('/x');`, /instead of page\.goto/], [`await page.waitForTimeout(5);`, /fixed time/],
    [`await login.signIn();`, /LoginPage has no method signIn\. It has: open, isOpen, enterUser/], [`console.log(process.env.X);`, /environment of framework/], [`const u = 'https://example.com';`, /Do not write addresses/],
    [``, /fixtures\/test/, `import { expect } from '@playwright/test';`], [``, /does not exist/, `import { X } from '../pages/none.page';`], [``, /csv\(\) and json\(\)/, `import fs from 'node:fs';`], [`await import('x');`, /load code/],
  ];
  for (const [body, message, top] of cases) assert.ok(says(spec(body, top)).some((m) => message.test(m)), `${body}${top ?? ''}: ${says(spec(body, top)).join(' | ')}`);
});

test('nothing is written twice', () => {
  assert.match(says({ path: 'pages/signin.page.ts', content: LOGIN[1]!.content.replace('class LoginPage', 'class SignInPage') }).join(), /already LoginPage in pages\/login\.page\.ts for \/login/);
  assert.match(says({ path: 'locators/other.locators.ts', content: `import { locators } from '../framework/locators';\nexport const o = locators({ name: (p) => p.getByLabel("Username") });` }).join(), /already loginLocators\.user/);
  assert.match(says({ path: 'pages/x.page.ts', content: 'export class X {}' }).join(), /must extend BasePage/);
  assert.deepEqual(says({ path: 'pages/more.page.ts', content: `import { LoginPage } from './login.page';\nexport class MoreLoginPage extends LoginPage { async more(): Promise<void> {} }` }), [], 'a page object can be extended');
});

test('a page object is made from the elements of a page and uses the locators that exist', () => {
  const part = (kind: string, name: string, locator: string, details = {}) => ({ kind, name, locator, details });
  const out = writePageObject("Sign in's page", '/sign-in', [
    part('input', 'Username', `getByLabel('Username')`), part('input', 'Password', `getByLabel('Password')`, { type: 'password' }), part('input', 'Remember me', `getByLabel('Remember me')`, { type: 'checkbox' }),
    part('button', 'Sign in', `getByRole('button', { name: 'Sign in' })`), part('button', 'Sign in', `getByRole('button', { name: 'Sign in' })`), part('heading', '2nd step', `getByRole('heading', { name: '2nd step' })`), part('link', 'Home', `getByRole('link', { name: 'Home' })`),
  ], inventory(project));
  assert.deepEqual(out.map((f) => f.path), ['locators/sign-in-s-page.locators.ts', 'pages/sign-in-s-page.page.ts']);
  assert.ok(!out[0]!.content.includes('Username') && out[1]!.content.includes('this.find(loginLocators.user)'), 'an existing locator is used again');
  assert.match(out[1]!.content, /class SignInSPagePage[\s\S]*tickRememberMe\(\)[\s\S]*pressSignIn\(\)/);
  assert.equal(out[0]!.content.match(/name: 'Sign in'/g)?.length, 1);
  for (const f of out) assert.deepEqual(syntaxErrors(f.content), [], f.content);
  assert.deepEqual(problemsOfChange(out, project), []);
});
