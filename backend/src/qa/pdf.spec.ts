import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runsOf, toPdf } from './pdf.js';

const report = (rows: number) => ({
  title: 'All test runs', project: 'Shop (SHOP)', scope: 'Runs finished.', generatedAt: '2026-12-24 10:00 Asia/Kolkata', generatedBy: 'Asha', summary: [{ label: 'Test runs', value: rows }, { label: 'Pass rate', value: '50%' }],
  columns: ['Run', 'Title', 'Result', 'Executed by'], rows: Array.from({ length: rows }, (_, i) => [`RUN-${i + 1}`, i % 2 ? 'Members can sign in ₹' : 'लॉगिन పరీక్ష', i % 2 ? 'Passed' : 'Failed', null]),
});

test('a text is split by the font it needs', () => {
  assert.deepEqual(runsOf('Test లాగిన్ ok'), [{ font: 'latin', text: 'Test ' }, { font: 'telugu', text: 'లాగిన్' }, { font: 'latin', text: ' ok' }]);
  assert.deepEqual(runsOf('क्\u200dष'), [{ font: 'devanagari', text: 'क्\u200dष' }]);
  assert.deepEqual(runsOf('a漢'), [{ font: 'latin', text: 'a?' }]);
});
test('a report becomes a PDF with numbered pages', async () => {
  const pages = async (rows: number) => { const pdf = await toPdf(report(rows)); assert.equal(pdf.subarray(0, 5).toString(), '%PDF-'); return Number(/\/Type \/Pages\s[^]*?\/Count (\d+)/.exec(pdf.toString('latin1'))?.[1]); };
  assert.equal(await pages(0), 1);
  assert.equal(await pages(3), 1);
  assert.ok(await pages(120) > 3);
});
