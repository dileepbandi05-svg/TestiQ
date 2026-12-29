import { unzipSync, zipSync, type Zippable } from 'fflate';
import { once } from 'node:events';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { Reporter } from './api.js';
import { withoutAnalytics } from './redact.js';
import { APP, giveToSandbox, killAll, ownFile, run } from './sandbox.js';

const MEDIA = /\.(png|jpe?g|webp|gif|woff2?|ttf|webm|mp4|zip)$/i;
const LARGEST = 95_000_000; // what the server accepts as one file
const TIME_LIMIT = 120_000;

/** Masks secrets in every text of a zip file, also inside the traces it contains. `change` can edit an entry first. */
export function redactZip(zip: Uint8Array, redact: (text: string) => string, change: (name: string, text: string) => string = (_, text) => text): Uint8Array {
  const out: Zippable = {};
  for (const [name, data] of Object.entries(unzipSync(zip))) {
    if (/\.zip$/i.test(name)) { out[name] = [redactZip(data, redact), { level: 0 }]; continue; }
    if (MEDIA.test(name)) { out[name] = [data, { level: 0 }]; continue; }
    const text = Buffer.from(data).toString('utf8');
    out[name] = Buffer.from(text).equals(data) ? Buffer.from(redact(change(name, text))) : data;
  }
  return zipSync(out);
}

/** Leaves out the traces that the browser configuration does not keep. The worker records one of every test for its own logs. */
export function withoutTraces(events: string, keep: string): string {
  if (keep === 'on') return events;
  const lines = events.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { method: string; params: any });
  const failed = new Set(lines.filter((l) => l.method === 'onTestEnd' && !['passed', 'skipped'].includes(l.params.result.status)).map((l) => l.params.result.id));
  return lines.map((l) => JSON.stringify(l.method === 'onAttach' && !(keep === 'retain-on-failure' && failed.has(l.params.resultId))
    ? { ...l, params: { ...l.params, attachments: l.params.attachments.filter((a: { name: string }) => a.name !== 'trace') } } : l)).join('\n') + '\n';
}

/** Makes the HTML and Allure reports of a finished run and stores them with its evidence. A report that fails does not change the result of the run. */
export async function storeReports(dir: string, kinds: string[], keepTrace: string, reporter: Reporter): Promise<void> {
  const blob = ownFile(dir, blobFile(dir));
  if (!blob) { reporter.log('system', 'There is no report, because Playwright did not finish.'); return; }
  try {
    if ((await stat(blob)).size > 2 * LARGEST) throw new Error('the evidence of this run is too large for one file');
    const work = join(dir, 'reports');
    for (const d of [work, join(work, 'blob')]) { await mkdir(d); await giveToSandbox(d); }
    await writeFile(join(work, 'blob', 'report.zip'), redactZip(await readFile(blob), reporter.redact, (name, text) => name === 'report.jsonl' ? withoutTraces(text, keepTrace) : text));
    await tool(dir, reporter, [join('@playwright', 'test', 'cli.js'), 'merge-reports', `--reporter=${kinds.map((k) => k === 'allure' ? 'allure-playwright' : k).join(',')}`, join(work, 'blob')],
      { PLAYWRIGHT_HTML_OUTPUT_DIR: join(work, 'html'), PLAYWRIGHT_HTML_OPEN: 'never' });
    // allure-playwright writes into the current folder, which is the project.
    if (kinds.includes('allure')) await allure(dir, reporter, join(dir, 'project', 'allure-results'));
    for (const kind of kinds) await store(dir, kind, reporter);
  } catch (e) {
    reporter.log('system', `The reports could not be made: ${e instanceof Error ? e.message : String(e)}`);
  }
}
const allure = (dir: string, reporter: Reporter, results: string): Promise<void> =>
  tool(dir, reporter, [join('allure', 'cli.js'), 'awesome', '--single-file', '--output', join(dir, 'reports', 'allure'), results], { ALLURE_NO_ANALYTICS: 'true' });

/** Packs a report into one file and keeps it with the run. */
async function store(dir: string, kind: string, reporter: Reporter): Promise<void> {
  const files = await folder(dir, join(dir, 'reports', kind));
  if (!files['index.html']) throw new Error(`the ${kind} report is empty`);
  if (kind === 'allure') files['index.html'] = Buffer.from(withoutAnalytics(Buffer.from(files['index.html']).toString('utf8')));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, [data, { level: MEDIA.test(name) ? 0 : 6 }]])) as Zippable);
  if (zip.length > LARGEST) { reporter.log('system', `The ${kind} report is too large to be stored.`); return; }
  const path = join(dir, `${kind}.zip`);
  await writeFile(path, zip);
  await reporter.evidence(path, `${kind}-report.zip`);
}

/** Makes the Allure report of results that a Java run wrote, after masking them. */
export async function storeAllure(dir: string, results: string, reporter: Reporter): Promise<void> {
  try {
    const work = join(dir, 'reports'), masked = join(work, 'results');
    for (const d of [work, masked]) { await mkdir(d); await giveToSandbox(d); }
    const files = await folder(dir, results);
    if (!Object.keys(files).length) throw new Error('Allure wrote no results');
    let size = 0;
    for (const [name, data] of Object.entries(files)) {
      if (name.includes('/') || (size += data.length) > 2 * LARGEST) throw new Error('the results are too large for one report');
      await writeFile(join(masked, name), MEDIA.test(name) ? data : reporter.redact(Buffer.from(data).toString('utf8')));
    }
    await allure(dir, reporter, masked);
    await store(dir, 'allure', reporter);
  } catch (e) {
    reporter.log('system', `The Allure report could not be made: ${e instanceof Error ? e.message : String(e)}`);
  }
}
export const blobFile = (dir: string): string => join(dir, 'blob', 'report.zip');

/** Runs a report tool as the sandbox user. It gets no password: everything it reads is already masked. */
async function tool(dir: string, reporter: Reporter, [cli, ...args]: string[], env: Record<string, string>): Promise<void> {
  const child = run(dir, [join(APP, 'node_modules', cli!), ...args], env, ['ignore', 'pipe', 'pipe']);
  let said = '';
  for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (d: Buffer) => { said = (said + d).slice(-2000); });
  const timer = setTimeout(() => child.kill('SIGKILL'), TIME_LIMIT);
  const stop = () => { child.kill('SIGKILL'); };
  reporter.stop.signal.addEventListener('abort', stop, { once: true });
  const [code] = await once(child, 'exit') as [number | null];
  clearTimeout(timer);
  await killAll(child);
  if (code) throw new Error(said.trim() || `the tool ended with code ${code}`);
}

async function folder(dir: string, root: string): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = ownFile(dir, join(e.parentPath, e.name));
    if (path) files[relative(root, join(e.parentPath, e.name)).split(sep).join('/')] = await readFile(path);
  }
  return files;
}
