import assert from 'node:assert/strict';
import { test } from 'node:test';
import { components, place, plain, secretFindings, trivyFindings, zapFindings, zapPlan } from './findings.js';

const alert = (o: object) => ({ pluginid: '40012', alertRef: '40012', name: 'XSS', riskcode: '3', confidence: '2', desc: '<p>a &lt;b&gt;</p><p>c</p>', solution: '<p>s</p>', reference: '<p>https://owasp.org/x</p><p>javascript:alert(1)</p>', cweid: '79', instances: [], ...o });

test('what ZAP found by attacking is one finding for each place, what it saw is one for the site', () => {
  const attack = (uri: string, param: string) => ({ uri, method: 'GET', param, attack: '<x>', evidence: '<x>' });
  const f = zapFindings({ site: [
    { '@name': 'http://shop', alerts: [alert({ instances: [attack('http://shop/a?q=1', 'q'), attack('http://shop/a?q=2', 'q'), attack('http://shop/b?q=1', 'q')] }), alert({ alertRef: '10038-1', riskcode: '2', instances: [1, 2, 3].map((n) => ({ uri: `http://shop/${n}`, method: 'GET', param: '', attack: '' })) })] },
    { '@name': 'http://elsewhere', alerts: [alert({ instances: [attack('http://elsewhere/', 'q')] })] },
  ] }, 'http://shop/start');
  assert.deepEqual(f.map((x) => [x.fingerprint, x.severity]), [['zap:40012:GET /a q', 'high'], ['zap:40012:GET /b q', 'high'], ['zap:10038-1:', 'medium']]);
  assert.equal(f[2]!.location, 'GET http://shop/1 and 2 more');
  assert.equal(f[0]!.description, 'a <b>\nc');
  assert.deepEqual(f[0]!.details['links'], ['https://owasp.org/x']);
});
test('a finding keeps its fingerprint when the installed version or the line changes', () => {
  const at = (InstalledVersion: string, StartLine: number) => trivyFindings({ Results: [
    { Target: 'package-lock.json', Class: 'lang-pkgs', Vulnerabilities: [{ VulnerabilityID: 'CVE-1', PkgName: 'x', InstalledVersion, FixedVersion: '2.0', Severity: 'CRITICAL', CVSS: { nvd: { V3Score: 9.1 } } }] },
    { Target: 'Dockerfile', Misconfigurations: [{ ID: 'DS-1', Title: 't', Severity: 'MEDIUM', Status: 'FAIL', CauseMetadata: { StartLine } }, { ID: 'DS-2', Status: 'PASS' }] }] }, 'repo');
  assert.deepEqual(at('1.0', 3).map((f) => f.fingerprint), at('1.1', 9).map((f) => f.fingerprint));
  assert.deepEqual(at('1.0', 3).map((f) => [f.severity, f.category]), [['critical', 'dependency'], ['medium', 'configuration']]);
  assert.equal(at('1.0', 3)[0]!.details['score'], 9.1);
});
test('components and secrets', () => {
  assert.deepEqual(components({ components: [{ name: 'lock' }, { name: 'core', group: '@a', version: '1', purl: 'pkg:npm/%40a/core@1', licenses: [{ license: { id: 'MIT' } }] }, { name: 'core', group: '@a', version: '1', purl: 'pkg:npm/%40a/core@1' }] }).map((c) => [c.name, c.kind]), [['@a/core', 'npm']]);
  assert.match(secretFindings([{ RuleID: 'aws-access-token', File: 'a.py', StartLine: 3, Commit: 'abcdef0123456789', Fingerprint: 'f' }], 'r')[0]!.location, /^a\.py, line 3, commit abcdef012345$/);
});
test('ZAP stays inside the permitted address', () => {
  const plan = (o: object) => zapPlan({ base: 'https://shop.test/app/', active: false, exclude: ['/pay'], minutes: 5, known: [], out: '/o', ...o }) as any;
  const context = plan({}).env.contexts[0];
  const inside = new RegExp(`^${context.includePaths[0]}$`), out = context.excludePaths.map((p: string) => new RegExp(`^${p.replace('(?i)', '')}$`, 'i'));
  for (const ok of ['https://shop.test/app', 'https://shop.test/app/x', 'https://shop.test/app?q=1']) assert.match(ok, inside);
  for (const no of ['https://shop.test/apple', 'https://shop.test.evil.example/app/', 'https://shopxtest/app/', 'https://shop.test/other']) assert.doesNotMatch(no, inside);
  for (const no of ['https://shop.test/app/logout', 'https://shop.test/app/Sign-Out?x=1', 'https://shop.test/app/pay/now']) assert.ok(out.some((r: RegExp) => r.test(no)), no);
  const types = (p: any) => p.jobs.map((j: any) => j.type);
  assert.ok(!types(plan({})).includes('activeScan'));
  const spider = plan({}).jobs.find((j: any) => j.type === 'spider').parameters;
  assert.deepEqual([spider.postForm, spider.processForm], [false, false]);
  assert.ok(types(plan({ active: true, api: '/openapi.json' })).includes('activeScan'));
  assert.deepEqual(plan({ known: [{ url: 'https://shop.test/app/a?q=1', method: 'GET' }, { url: 'https://other.test/', method: 'GET' }] }).jobs.find((j: any) => j.type === 'requestor').requests.length, 1);
  assert.equal(plan({ header: { name: 'X-Key', value: 'v' } }).jobs.find((j: any) => j.type === 'replacer').rules[0].url, context.includePaths[0]);
});
test('addresses without made-up values, text without HTML', () => {
  assert.equal(place('http://a/b?q=%3Cscript%3E&x=2'), 'http://a/b?q=1&x=1');
  assert.equal(plain('<p>1 &amp;lt; 2</p>'), '1 &lt; 2');
});
