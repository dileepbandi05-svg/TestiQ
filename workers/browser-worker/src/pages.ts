import { readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { AxeResults, RunOptions } from 'axe-core';
import type { BrowserContext, Page } from '@playwright/test';
import type { Job, Reporter } from './api.js';
import { signInWith } from './explore.js';
import { comparePictures } from './pictures.js';
import { sandboxBrowser, workspace } from './sandbox.js';
import { addressOf } from './services/api-tests.js';
import { eachTest, TimeLimit, type Outcome } from './services/suite.js';

export interface PageDefinition {
  path: string; signIn: boolean; width: number; height: number; fullPage: boolean; waitFor?: string; hide: string[]; compare: boolean; tolerance: number; accessibility: string; timeoutMs: number;
}
const IMPACTS = ['minor', 'moderate', 'serious', 'critical'];
/** A picture of a longer page would not fit into the memory of the worker. */
const LONGEST = 10_000;

/** Opens pages, compares their pictures with the approved ones and looks for barriers. Presses nothing and submits only the login form. */
export async function runPageTests(job: Job, reporter: Reporter): Promise<void> {
  const dir = await workspace(job.id);
  const { browser, close } = await sandboxBrowser(dir);
  reporter.stop.signal.addEventListener('abort', () => { void browser.close().catch(() => {}); }, { once: true });
  reporter.log('system', `Running ${job.settings.tests.length} page tests of "${job.settings.collection}" against ${job.environment.name} (${job.environment.baseUrl})`);
  const contexts = new Map<boolean, Promise<BrowserContext>>();
  /** Tests that sign in share one session, and the others another. */
  const contextFor = (signIn: boolean): Promise<BrowserContext> => {
    let context = contexts.get(signIn);
    if (!context) {
      context = browser.newContext({ acceptDownloads: false, reducedMotion: 'reduce' }).then(async (c) => { if (signIn) await signInWith(c, job, reporter); return c; });
      contexts.set(signIn, context);
    }
    return context;
  };
  try {
    await eachTest<PageDefinition>(job, reporter, 'Chromium', async ({ id, definition: d }, out) => {
      const page = await (await contextFor(d.signIn)).newPage();
      page.on('dialog', (dialog) => { void dialog.dismiss().catch(() => {}); });
      try {
        page.setDefaultTimeout(d.timeoutMs);
        await openPage(page, job, d, out);
        if (d.compare) await compare(page, d, await reporter.baseline(id), out);
        if (d.accessibility !== 'off') await checkAccess(page, d.accessibility, out);
      } finally {
        await page.close().catch(() => {});
      }
    });
  } finally {
    await close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function openPage(page: Page, job: Job, d: PageDefinition, out: Outcome): Promise<void> {
  const url = addressOf(job.environment.baseUrl, d.path).href;
  const started = Date.now();
  await page.setViewportSize({ width: d.width, height: d.height });
  const late = (e: Error): never => {
    if (e.name === 'TimeoutError') throw new TimeLimit(`${url} was not ready within ${d.timeoutMs} ms${d.waitFor ? `, or has no ${d.waitFor}` : ''}.`);
    throw new Error(`${url}: ${e.message.split('\n')[0]!.replace(/^page\.\w+: /, '')}`);
  };
  const response = await page.goto(url, { waitUntil: 'load' }).catch(late);
  const status = response ? response.status() : 200;
  if (status >= 400) throw new Error(`${url} answered ${status}.`);
  if (d.waitFor) await page.locator(d.waitFor).first().waitFor({ state: 'visible' }).catch(late);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  out.steps.push({ title: `Open ${url}${page.url() === url ? '' : `, which led to ${page.url()}`}`, durationMs: Date.now() - started });
}

async function compare(page: Page, d: PageDefinition, baseline: Buffer | undefined, out: Outcome): Promise<void> {
  const started = Date.now();
  const length = d.fullPage ? await page.evaluate(() => document.documentElement.scrollHeight) : d.height;
  const mask = d.hide.map((selector) => page.locator(selector));
  const shoot = () => page.screenshot({
    animations: 'disabled', caret: 'hide', scale: 'css', mask, maskColor: '#808080', fullPage: d.fullPage && length <= LONGEST,
    ...(d.fullPage && length > LONGEST && { fullPage: true, clip: { x: 0, y: 0, width: d.width, height: LONGEST } }),
  });
  // Taken until two pictures in a row are equal, so that something still loading does not count.
  let actual = await shoot();
  let steady = false;
  for (let n = 0; n < 8 && !steady; n++) {
    await page.waitForTimeout(250);
    const next = await shoot();
    steady = next.equals(actual);
    actual = next;
  }
  out.files.push({ suffix: '-actual.png', data: actual });
  const step = (error?: string, title = 'Compare the picture') => { out.steps.push({ title, durationMs: Date.now() - started, ...(error && { error }) }); if (error) out.errors.push(error); };
  const moving = steady ? '' : ' The page did not come to rest. Hide the parts that keep moving.';
  if (!baseline) return step(`There is no approved picture for this environment yet. Look at the new one, and approve it if it is right.${moving}`);
  out.files.push({ suffix: '-baseline.png', data: baseline });
  const { percent, pixels, resized, difference } = comparePictures(baseline, actual);
  const share = `${pixels && percent < 0.01 ? 'less than 0.01' : percent.toFixed(2)}%`;
  if (pixels) out.files.push({ suffix: '-difference.png', data: difference });
  if (percent > d.tolerance) return step(`${share} of the picture differs, ${d.tolerance}% is allowed.${resized ? ` ${resized}` : ''}${moving}`);
  step(undefined, pixels ? `Compare the picture: ${share} differs, ${d.tolerance}% is allowed` : 'Compare the picture: no difference');
}

let axe: Promise<string> | undefined;
async function checkAccess(page: Page, level: string, out: Outcome): Promise<void> {
  const started = Date.now();
  axe ??= readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  // Frames of other sites are looked at as well. One that cannot be reached is listed as not checked.
  for (const frame of page.frames()) await frame.evaluate(await axe).catch(() => {});
  const { violations, incomplete, passes } = await page.evaluate((options) => (window as unknown as { axe: { run(o: object): Promise<AxeResults> } }).axe.run(options),
    { resultTypes: ['violations', 'incomplete', 'passes'] } satisfies RunOptions);
  if (!violations.length && !passes.length) throw new Error('Accessibility could not be checked: the page has nothing to look at.');
  const rank = (impact?: string | null) => IMPACTS.indexOf(impact ?? 'minor');
  violations.sort((a, b) => rank(b.impact) - rank(a.impact));
  for (const v of violations) {
    const text = `${v.impact ?? 'minor'}: ${v.help} (${v.nodes.length} ${v.nodes.length === 1 ? 'place' : 'places'}, ${v.id})`;
    const counts = rank(v.impact) >= rank(level);
    out.steps.push({ title: `Accessibility, ${text}`, durationMs: 0, ...(counts && { error: text }) });
    if (counts) out.errors.push(`Accessibility, ${text}`);
  }
  out.steps.push({ title: `Accessibility: ${passes.length} rules passed, ${violations.length} broken, ${incomplete.length} for a person to decide`, durationMs: Date.now() - started });
  const list = (title: string, rules: AxeResults['violations']) => rules.length ? [title, '', ...rules.flatMap((v) => [
    `[${v.impact ?? 'minor'}] ${v.help} (${v.id})`, `  ${v.helpUrl}`,
    ...v.nodes.slice(0, 20).flatMap((n) => [`  - ${n.target.flat().join(' ')}`, `    ${n.html.slice(0, 300)}`, ...(n.failureSummary ?? '').split('\n').map((l) => `    ${l}`)]),
    ...(v.nodes.length > 20 ? [`  and ${v.nodes.length - 20} more`] : []), '',
  ])] : [];
  out.files.push({ suffix: '-accessibility.txt', text: [`Accessibility of ${page.url()}`, 'An automatic check finds only a part of all barriers. A person has to check the rest.', '',
    ...list('BROKEN', violations), ...list('FOR A PERSON TO DECIDE', incomplete)].join('\n') });
}
