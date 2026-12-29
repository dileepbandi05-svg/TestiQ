import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTable, toCsv, toHtml, toXlsx } from './tabular.js';

const rows = [['Title', 'Note'], ['Log in', 'a, "quoted"\nsecond line'], ['=1+1', 'தமிழ்']];

for (const [name, make] of [['t.csv', () => toCsv(rows)], ['t.xlsx', () => toXlsx(rows, 'S')]] as const) {
  test(`${name}: text survives a round trip, formulas included`, async () => {
    const back = await readTable({ originalname: name, buffer: Buffer.from(await make()) }, ['title']);
    assert.deepEqual(back.map((r) => [r.get('title'), r.get('note')]), rows.slice(1));
    assert.equal(back[1]!.line, 3);
  });
}

test('formula text is neutralised in CSV', () => {
  assert.match(toCsv([['x'], ['=cmd()'], ['@a']]).toString(), /'=cmd\(\)[\s\S]*'@a/);
});

test('unreadable files and missing columns are refused', async () => {
  await assert.rejects(readTable({ originalname: 'x.xlsx', buffer: Buffer.from('nope') }, []), /could not be read/);
  await assert.rejects(readTable({ originalname: 'x.csv', buffer: Buffer.from('a,b\n1,2') }, ['title']), /Missing columns: title/);
});

test('HTML reports escape their content', () => {
  const html = toHtml({ title: '<script>', project: 'p', scope: '', generatedAt: '', generatedBy: '', summary: [], columns: ['c'], rows: [['<img onerror=x>']] }).toString();
  assert.doesNotMatch(html, /<script>|<img/);
});
