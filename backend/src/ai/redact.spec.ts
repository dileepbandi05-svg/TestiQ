import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hideSecrets, Redactor } from './redact.js';

test('secrets are hidden and can be put back', () => {
  const code = `await page.getByLabel('Password').fill('S3cret!x');\nconst apiKey = "abcd1234efgh";\nfetch('https://bob:hunter2@example.com', { headers: { Authorization: 'Bearer abcdefghijklmnop' } });`;
  const r = new Redactor();
  const hidden = r.hide(code);
  for (const secret of ['S3cret!x', 'abcd1234efgh', 'hunter2', 'abcdefghijklmnop']) assert.ok(!hidden.includes(secret), `${secret} in ${hidden}`);
  assert.equal(r.restore(hidden), code);
  assert.equal(r.hide(hidden), hidden, 'hiding twice changes nothing');
});
test('ordinary text and test values stay as they are', () => {
  for (const text of [`A wrong password shows 'Invalid credentials'`, `await page.getByLabel('Password').fill('wrong-password');`, 'password: process.env.PASSWORD', 'The token expires after 15 minutes']) {
    assert.equal(new Redactor().hide(text), text);
  }
});
test('nested values are hidden too', () => {
  assert.deepEqual(hideSecrets({ logs: ['password=topsecret1'], n: 1 }), { logs: ['password=HIDDEN_1'], n: 1 });
});
