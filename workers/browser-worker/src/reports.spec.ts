import { strToU8, unzipSync, zipSync } from 'fflate';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redactor, withoutAnalytics } from './redact.js';
import { redactZip, withoutTraces } from './reports.js';

test('secrets are masked in a report, also inside its traces', () => {
  const secret = 'S@mple "pass" 1';
  const trace = zipSync({ 'test.trace': strToU8(JSON.stringify({ value: secret })) });
  const picture = Uint8Array.from([0x89, 0x50, 0xff, 0x00]);
  const out = unzipSync(redactZip(zipSync({ 'report.jsonl': strToU8(JSON.stringify({ title: secret })), 'resources/a.zip': trace, 'resources/b.png': picture }), redactor([secret])));
  assert.equal(Buffer.from(out['report.jsonl']!).toString(), '{"title":"********"}');
  assert.equal(Buffer.from(unzipSync(out['resources/a.zip']!)['test.trace']!).toString(), '{"value":"********"}');
  assert.deepEqual(out['resources/b.png'], picture);
});

test('a report has only the traces that the configuration keeps', () => {
  const end = (id: string, status: string) => ({ method: 'onTestEnd', params: { test: {}, result: { id, status } } });
  const attach = (resultId: string) => ({ method: 'onAttach', params: { resultId, attachments: [{ name: 'trace' }, { name: 'screenshot' }] } });
  const events = [attach('good'), end('good', 'passed'), attach('bad'), end('bad', 'failed')].map((e) => JSON.stringify(e)).join('\n');
  const names = (keep: string) => withoutTraces(events, keep).split('\n').filter((l) => l.includes('onAttach')).map((l) => JSON.parse(l).params.attachments.length);
  assert.deepEqual(names('on'), [2, 2]);
  assert.deepEqual(names('retain-on-failure'), [1, 2]);
  assert.deepEqual(names('off'), [1, 1]);
});

test('an Allure report contacts nobody when it is opened', () => {
  const html = `<body><script>window.allure = {};</script>\n<script async src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>
<script>\n  window.dataLayer = window.dataLayer || [];\n  gtag('config', 'G-1');\n</script><script>report()</script></body>`;
  assert.equal(withoutAnalytics(html).replace(/\s+/g, ' '), '<body><script>window.allure = {};</script> <script>report()</script></body>');
});
