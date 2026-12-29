import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { decryptSecret, encryptSecret } from './secrets.js';

const key = randomBytes(32);

test('a secret round-trips and is not stored in the clear', () => {
  const sealed = encryptSecret('pässword', key, 'env:1');
  assert.equal(sealed.includes(Buffer.from('pässword')), false);
  assert.equal(decryptSecret(sealed, key, 'env:1'), 'pässword');
});

test('the same secret encrypts differently each time', () => {
  assert.notDeepEqual(encryptSecret('x', key, 'env:1'), encryptSecret('x', key, 'env:1'));
});

test('a secret cannot be moved to another row, tampered with, or read with another key', () => {
  const sealed = encryptSecret('x', key, 'env:1');
  assert.throws(() => decryptSecret(sealed, key, 'env:2'));
  assert.throws(() => decryptSecret(sealed, randomBytes(32), 'env:1'));
  sealed[sealed.length - 1]! ^= 1;
  assert.throws(() => decryptSecret(sealed, key, 'env:1'));
});
