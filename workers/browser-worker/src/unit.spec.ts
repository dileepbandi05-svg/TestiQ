import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { missingLocator, recommend, similarity, snapshotElements } from './heal.js';
import { mayOpen, routeOf } from './explore.js';
import { portable, script, testSteps } from './recording.js';
import { redactor, redactTrace } from './redact.js';

test('secrets are masked in every spelling a trace or log uses', async () => {
  const secret = 'p"ä&ss 1/+';
  const redact = redactor([secret, null, '']);
  for (const text of [secret, JSON.stringify({ v: secret }), JSON.stringify(JSON.stringify({ v: secret })), encodeURIComponent(secret), new URLSearchParams({ secret }).toString(), btoa(unescape(encodeURIComponent(secret)))]) {
    assert.match(redact(text), /\*{8}/, text);
  }
  const path = join(await mkdtemp(join(tmpdir(), 'q-')), 'trace.zip');
  const binary = new Uint8Array([0xff, 0xfe, 0, 1]);
  await writeFile(path, zipSync({ 'a.trace': strToU8(JSON.stringify({ value: secret })), 'resources/x': binary }));
  await redactTrace(path, redact);
  const after = unzipSync(await readFile(path));
  assert.equal(Buffer.from(after['a.trace']!).toString(), '{"value":"********"}');
  assert.deepEqual([...after['resources/x']!], [...binary]);
});

test('suggests the renamed button, and nothing when no element is similar', () => {
  const elements = snapshotElements('- heading "Members" [level=1] [ref=e2]\n  - button "Save member" [ref=e3]\n  - link "Save member list" [ref=e4]\n  - textbox "Full name" [ref=e5]: x');
  assert.equal(elements.length, 4);
  assert.equal(recommend("getByRole('button', { name: 'Save' })", elements)[0]?.locator, "getByRole('button', { name: 'Save member', exact: true })");
  assert.equal(recommend("locator('#save-member')", elements)[0]?.score, 1);
  assert.equal(recommend("getByLabel('Name')", elements)[0]?.locator, "getByRole('textbox', { name: 'Full name', exact: true })");
  assert.deepEqual(recommend("getByRole('button', { name: 'Delete' })", elements), []);
  assert.ok(similarity('Sign in', 'Sign in') === 1);
});

test('reads the missing locator from a timeout, but not when the element exists', () => {
  assert.equal(missingLocator("Test timeout\nCall log:\n  - waiting for getByRole('button', { name: 'Save' })\n"), "getByRole('button', { name: 'Save' })");
  assert.equal(missingLocator("waiting for getByText('x')\n - locator resolved to <p>"), undefined);
});

test('recorded code holds no address, user name or password, and reads well as a test case', () => {
  const env = { baseUrl: 'http://shop.test/app', username: 'asha', password: "p'w" };
  const steps = [
    { name: 'navigate', code: portable("await page.goto('http://shop.test/login');", env, false) },
    { name: 'fill', code: portable("await page.getByLabel('User').fill('asha');", env, false) },
    { name: 'fill', code: portable("await page.getByRole('textbox', { name: 'Password' }).fill('typed by hand');", env, true) },
    { name: 'click', code: "await page.getByRole('button', { name: 'Sign in' }).click();" },
    { name: 'assertVisible', code: "await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();" },
  ];
  const code = script(steps);
  assert.match(code, /goto\('\/login'\)/);
  assert.match(code, /fill\(process\.env\.QORVEX_USERNAME!\)/);
  assert.match(code, /fill\(process\.env\.QORVEX_PASSWORD!\)/);
  assert.doesNotMatch(code, /shop\.test|asha|typed by hand/);
  assert.deepEqual(testSteps(steps).at(-1), { text: 'Click button "Sign in"', expected: 'heading "Home" is visible' });
  assert.equal(testSteps(steps)[2]!.text, 'Enter the test account password in textbox "Password"');
});

test('the explorer opens pages of the same site only, and never links that change something', () => {
  const ok = (href: string, label = '') => mayOpen(href, label, 'http://shop.test');
  assert.ok(ok('http://shop.test/members?page=2'));
  for (const href of ['http://other.test/', 'http://shop.test/logout', 'http://shop.test/members/3/delete', 'http://shop.test/x?action=remove', 'http://shop.test/a.pdf', 'mailto:a@b.c']) assert.ok(!ok(href), href);
  assert.ok(!ok('http://shop.test/s/1', 'Sign out'));
  assert.equal(routeOf('http://shop.test/members/17/'), '/members/:id');
  assert.equal(routeOf('http://shop.test/#/orders/3?x=1'), '/#/orders/:id');
});
