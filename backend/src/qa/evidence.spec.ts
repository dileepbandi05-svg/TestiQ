import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evidenceType } from './evidence-store.js';

const png = Buffer.from('89504e470d0a1a0a00', 'hex');
test('evidence is accepted by type and content', () => {
  assert.equal(evidenceType('Shot.PNG', png), 'image/png');
  assert.equal(evidenceType('server.log', Buffer.from('ok')), 'text/plain');
});
test('scripts, unknown types and disguised files are refused', () => {
  for (const name of ['x.html', 'x.svg', 'x.exe', 'noextension']) assert.throws(() => evidenceType(name, png), /not accepted/);
  assert.throws(() => evidenceType('x.png', Buffer.from('<script>')), /does not match/);
  assert.throws(() => evidenceType('x.txt', Buffer.from([1, 0, 2])), /does not match/);
});
