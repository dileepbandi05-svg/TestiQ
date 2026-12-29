import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findLocators, locate, normalise } from './locators.js';

const code = `test('x', async ({ page }) => {
  await page.getByRole("button", { name: "Save (all)" }).click();
  await page.locator('#list').getByText('Row').first().click();
  await expect(page.getByLabel('Total')).toHaveText('3');
});`;

test('finds whole locator chains, including brackets inside names', () => {
  assert.deepEqual(findLocators(code).map((l) => l.text),
    ['getByRole("button", { name: "Save (all)" })', `locator('#list').getByText('Row').first()`, `getByLabel('Total')`]);
});
test('ignores quotes and spacing, but not the text of a name', () => {
  assert.equal(normalise('getByRole("button", { name: "A b" })'), normalise("getByRole('button',{name:'A b'})"));
  assert.notEqual(normalise("getByText('A b')"), normalise("getByText('Ab')"));
});
test('locates the reported locator and knows when it is part of an assertion', () => {
  const button = locate(code, 2, "getByRole('button', { name: 'Save (all)' })");
  assert.equal(button?.line, 2);
  assert.equal(button?.inAssertion, false);
  assert.equal(locate(code, 99, "getByLabel('Total')")?.inAssertion, true);
  assert.equal(locate(code, 2, "getByText('Other')"), undefined);
});
