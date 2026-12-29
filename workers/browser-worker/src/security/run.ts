import { once } from 'node:events';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import type { Job, Reporter } from '../api.js';
import { resolveTarget } from '../services/target.js';
import { giveToSandbox, killAll, ownFile, run, workspace } from '../sandbox.js';
import { components, type Component, type Finding, secretFindings, trivyFindings, zapFindings, zapPlan } from './findings.js';

const CACHE = process.env['QORVEX_SCAN_CACHE'] ?? '/cache';
/** Size of the last message. The server accepts 8 MB. */
const LARGEST = 6_000_000;
export const VERSIONS = { zap: '2.17.1', trivy: '0.77.0', gitleaks: '8.30.1' };

/** Runs one scanner to its end. The scanners read what strangers wrote, so they run as the user without rights. */
async function tool(dir: string, reporter: Reporter, program: string, args: string[], options: { env?: Record<string, string>; accept?: number[]; show?: (line: string) => string | undefined } = {}): Promise<string> {
  const child = run(dir, args, options.env ?? {}, ['ignore', 'pipe', 'pipe'], program);
  let said = '';
  for (const stream of [child.stdout!, child.stderr!]) {
    let rest = '';
    stream.setEncoding('utf8').on('data', (d: string) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop()!.slice(-10_000);
      for (const line of lines) { said = `${said}${line}\n`.slice(-20_000); const text = options.show ? options.show(line) : line; if (text) reporter.log('stdout', text); }
    });
  }
  const stop = () => { child.kill('SIGKILL'); void killAll(child); };
  reporter.stop.signal.addEventListener('abort', stop, { once: true });
  if (reporter.stop.signal.aborted) stop();
  const [code] = await Promise.race([once(child, 'close'), once(child, 'error').then(([e]) => { throw e; })]) as [number | null];
  reporter.stop.signal.removeEventListener('abort', stop);
  await killAll();
  if (reporter.stop.signal.aborted) throw new Error('stopped');
  if (!(options.accept ?? [0]).includes(code ?? -1)) throw Object.assign(new Error(`${program.split('/').pop()} ended with code ${code}. ${said.trim().split('\n').slice(-6).join('\n')}`), { said });
  return said;
}

async function json(dir: string, path: string): Promise<any> {
  const own = ownFile(dir, path);
  if (!own) throw new Error(`The scanner wrote no report ${path.split('/').pop()}.`);
  return JSON.parse(await readFile(own, 'utf8'));
}

export async function runScan(job: Job, reporter: Reporter): Promise<void> {
  const dir = await workspace(job.id);
  try {
    const out = join(dir, 'out');
    await mkdir(out); await giveToSandbox(out);
    const { scan } = job.settings as { scan: string };
    const result = scan === 'repository' ? await repository(job, reporter, dir, out) : scan === 'image' ? await image(job, reporter, dir, out) : await website(job, reporter, dir, out);
    if (reporter.stop.signal.aborted) return;
    const order = ['critical', 'high', 'medium', 'low', 'info'];
    result.findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
    reporter.log('system', result.findings.length ? `Found: ${order.map((s) => [result.findings.filter((f) => f.severity === s).length, s] as const).filter(([n]) => n).map(([n, s]) => `${n} ${s}`).join(', ')}` : 'Found nothing');
    // Never leaves something out silently: a list that is too long is an error, not a clean result.
    if (result.findings.length > 3000 || JSON.stringify(result).length > LARGEST) {
      result.components = undefined;
      if (result.findings.length > 3000 || JSON.stringify(result).length > LARGEST) throw new Error(`This scan found ${result.findings.length} weaknesses, too many to be listed. The reports of the scanners are below. Scan a smaller part.`);
      reporter.log('system', 'The list of software is too long to be stored. It is in the file sbom.cdx.json.');
    }
    await reporter.finish({ outcome: 'completed', scan: result });
  } finally {
    await killAll();
    await rm(dir, { recursive: true, force: true });
  }
}
interface Result { summary: Record<string, unknown>; findings: Finding[]; components?: Component[] }

async function website(job: Job, reporter: Reporter, dir: string, out: string): Promise<Result> {
  const { settings } = job;
  const active = settings.scan !== 'web';
  const base = job.environment.baseUrl;
  await resolveTarget(new URL(base).hostname);
  const secret = job.secrets?.['header'];
  if (settings.header && !secret) throw new Error(`The secret "${settings.header.secret}" of this environment was deleted.`);
  const header = settings.header && { name: settings.header.name as string, value: `${settings.header.prefix}${secret}` };
  const minutes = settings.minutes ?? 15;
  const plan = join(dir, 'plan.yaml');
  await writeFile(plan, JSON.stringify(zapPlan({ base, active, api: settings.openApiPath, exclude: settings.exclude ?? [], minutes, known: job.known ?? [], header, out })), { mode: 0o600 });
  await giveToSandbox(plan);
  reporter.log('system', active ? `OWASP ZAP attacks ${job.environment.name} (${base}) for at most ${minutes} minutes` : `OWASP ZAP opens the pages of ${job.environment.name} (${base}) and looks at the answers. It sends no attacks and no forms`);
  let addresses = 0, complete = true;
  // 2 means that something was noted on the way. The notes are in the log.
  const said = await tool(dir, reporter, 'java', ['-Xmx768m', '-Djava.awt.headless=true', '-jar', `/opt/zap/zap-${VERSIONS.zap}.jar`, '-dir', join(dir, 'home', 'zap'), '-cmd', '-silent', '-autorun', plan], {
    accept: [0, 2],
    show: (line) => {
      const n = /found (\d+) URLs/.exec(line) ?? /added (\d+) URLs/.exec(line);
      if (n) addresses = Math.max(addresses, Number(n[1]));
      const took = /^Job activeScan finished, time taken: (\d+):(\d+):(\d+)/.exec(line);
      if (took && Number(took[1]) * 3600 + Number(took[2]) * 60 + Number(took[3]) >= minutes * 60) complete = false;
      return /^\s*(Job |Automation|Error|Warn|\t)/.test(line) && !/^Job \S+ set /.test(line) ? line : undefined;
    },
  }).catch((e: Error & { said?: string }) => {
    const why = /failed to access URL (\S+)[^\n]*?: (.*)/.exec(e.said ?? '');
    throw why ? new Error(`${why[1]} could not be opened: ${why[2]}`) : e;
  });
  if (!complete) reporter.log('system', `The time of ${minutes} minutes was used up before every attack was tried. What was not found is therefore not marked as repaired.`);
  const report = await json(dir, join(out, 'zap.json'));
  if (!addresses && !/URLs/.test(said)) reporter.log('system', 'ZAP did not say how many addresses it opened.');
  if (settings.openApiPath && !addresses) throw new Error(`No requests could be made from the OpenAPI document at ${settings.openApiPath}.`);
  await writeFile(join(dir, 'zap-report.json'), reporter.redact(JSON.stringify(report, null, 1)));
  await reporter.evidence(join(dir, 'zap-report.json'));
  const page = ownFile(dir, join(out, 'zap.html'));
  if (page) {
    await writeFile(join(dir, 'zap-report.zip'), zipSync({ 'zap-report.html': Buffer.from(reporter.redact(await readFile(page, 'utf8'))) }));
    await reporter.evidence(join(dir, 'zap-report.zip'));
  }
  return { summary: { tools: { 'OWASP ZAP': VERSIONS.zap }, addresses, complete }, findings: zapFindings(report, base) };
}

async function repository(job: Job, reporter: Reporter, dir: string, out: string): Promise<Result> {
  const { url, branch } = job.settings.repository as { url: string; branch: string };
  await resolveTarget(new URL(url).hostname);
  const token = job.secrets?.['git'];
  const basic = token && Buffer.from(`x-access-token:${token}`).toString('base64');
  if (basic) reporter.hide(basic);
  const config: [string, string][] = [['http.followRedirects', 'false'], ['core.symlinks', 'false'], ['core.hooksPath', '/dev/null'], ['credential.helper', ''], ...(basic ? [[`http.${new URL(url).origin}/.extraHeader`, `Authorization: Basic ${basic}`] as [string, string]] : [])];
  reporter.log('system', `Copying ${url}, branch ${branch}, with its history`);
  const source = join(dir, 'source');
  await mkdir(source); await giveToSandbox(source);
  await tool(dir, reporter, 'git', ['clone', '--quiet', '--single-branch', '--branch', branch, '--', url, source], {
    // The token goes in through the environment, because the arguments of a program can be seen by others.
    env: { GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'http:https', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: String(config.length), ...Object.fromEntries(config.flatMap(([k, v], n) => [[`GIT_CONFIG_KEY_${n}`, k], [`GIT_CONFIG_VALUE_${n}`, v]])) },
  });
  const commit = (await tool(dir, reporter, 'git', ['-C', source, 'rev-parse', 'HEAD'], { show: () => undefined })).trim().split('\n')[0]!;
  // Files with which a repository could switch parts of its own scan off. What is not a problem is decided in TestiQ, where everyone sees it.
  for (const name of ['.gitleaks.toml', '.gitleaksignore', 'trivy.yaml', '.trivyignore', '.trivyignore.yaml']) await rm(join(source, name), { recursive: true, force: true });

  const { findings, parts } = await trivy(reporter, dir, out, ['fs', '--scanners', 'vuln,misconfig', source], url);
  const own = join(dir, 'gitleaks.toml');
  await writeFile(own, 'title = "TestiQ"\n[extend]\nuseDefault = true\n'); await giveToSandbox(own);
  reporter.log('system', 'Gitleaks looks for keys and passwords in every commit');
  await tool(dir, reporter, 'gitleaks', ['git', '--no-banner', '--no-color', '--config', own, '--gitleaks-ignore-path', out, '--ignore-gitleaks-allow', '--redact=100', '--exit-code', '0', '--report-format', 'json', '--report-path', join(out, 'gitleaks.json'), source]);
  const secrets = await json(dir, join(out, 'gitleaks.json')) as any[];
  await copy(reporter, dir, join(out, 'gitleaks.json'), 'gitleaks-report.json');
  return { summary: { tools: { Trivy: VERSIONS.trivy, Gitleaks: VERSIONS.gitleaks }, commit }, findings: [...findings, ...secretFindings(secrets ?? [], url)], components: parts };
}

async function image(job: Job, reporter: Reporter, dir: string, out: string): Promise<Result> {
  const name = job.settings.image as string;
  const first = name.split('/')[0]!;
  // A first part with a dot, a colon or "localhost" is the server to fetch from.
  if (name.includes('/') && (/[.:]/.test(first) || first === 'localhost')) await resolveTarget(first.replace(/:\d+$/, ''));
  const { findings, parts } = await trivy(reporter, dir, out, ['image', '--image-src', 'remote', '--scanners', 'vuln', name], name);
  return { summary: { tools: { Trivy: VERSIONS.trivy } }, findings, components: parts };
}

async function trivy(reporter: Reporter, dir: string, out: string, args: string[], target: string): Promise<{ findings: Finding[]; parts: Component[] }> {
  reporter.log('system', 'Trivy compares the software with the lists of known weaknesses. The first scan fetches these lists, which takes some minutes');
  const env = { TRIVY_CACHE_DIR: CACHE, TRIVY_DISABLE_TELEMETRY: 'true', TRIVY_SKIP_VERSION_CHECK: 'true', TRIVY_NO_PROGRESS: 'true' };
  const raw = join(out, 'trivy.json'), sbom = join(out, 'sbom.json');
  const [command, ...rest] = args as [string, ...string[]];
  const quiet = (line: string) => line.replace(/\u001b\[[0-9;]*m/g, '').replace(/^\S+\t/, '').replaceAll(`${dir}/source`, '.');
  await tool(dir, reporter, 'trivy', [command, '--format', 'json', '--list-all-pkgs', '--output', raw, ...rest], { env, show: quiet });
  await tool(dir, reporter, 'trivy', ['convert', '--format', 'cyclonedx', '--output', sbom, raw], { env, show: () => undefined });
  const [report, list] = [await json(dir, raw), await json(dir, sbom)];
  await copy(reporter, dir, raw, 'trivy-report.json');
  await copy(reporter, dir, sbom, 'sbom.cdx.json');
  return { findings: trivyFindings(report, target), parts: components(list) };
}

async function copy(reporter: Reporter, dir: string, from: string, name: string): Promise<void> {
  const text = reporter.redact(await readFile(ownFile(dir, from)!, 'utf8')).replaceAll(`${dir}/source`, '.');
  if (Buffer.byteLength(text) > 95_000_000) { reporter.log('system', `${name} is too large to be stored.`); return; }
  await writeFile(join(dir, name), text);
  await reporter.evidence(join(dir, name));
}
