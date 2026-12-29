import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import type { Job, Reporter } from './api.js';
import { inspectPage, type Component } from './inspect.js';
import { sandboxBrowser, workspace } from './sandbox.js';

interface MapPage {
  route: string; url: string; title: string; httpStatus: number | null; depth: number; requiresLogin: boolean;
  requests: { method: string; path: string; status: number | null }[]; consoleErrors: string[]; components: Component[];
}

/** Links that may change something or end the session are listed on the map, but never opened. */
const UNSAFE = /\b(log-?_?\s?out|sign-?_?\s?out|delete|remove|destroy|cancel|unsubscribe|deactivate|approve|reject|pay|confirm|reset)\b/i;
const FILE = /\.(pdf|zip|docx?|xlsx?|csv|png|jpe?g|gif|svg|webp|mp[34]|webm|exe|apk|dmg|xml|json|ics)$/i;

/** The path with ids replaced, so /members/17 and /members/18 are one page. Client-side routes after # count too. */
export function routeOf(address: string): string {
  const url = new URL(address);
  const path = url.pathname + (/^#!?\//.test(url.hash) ? url.hash.split('?')[0] : '');
  return path.split('/').map((part) => (/^(\d+|[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{24,})$/i.test(part) ? ':id' : part)).join('/').replace(/(.)\/$/, '$1');
}

export const mayOpen = (href: string, label: string, origin: string): boolean => {
  if (!URL.canParse(href)) return false;
  const url = new URL(href);
  return url.origin === origin && !FILE.test(url.pathname) && !UNSAFE.test(decodeURI(url.pathname + url.search).replace(/[/_=&?-]/g, ' ')) && !UNSAFE.test(label);
};

/** Opens the application like a visitor: follows links only, never submits a form or presses a button, and stays on one site. */
export async function explore(job: Job, reporter: Reporter): Promise<void> {
  const { maxPages, maxDepth, signIn } = job.settings as { maxPages: number; maxDepth: number; signIn: boolean };
  const origin = new URL(job.environment.baseUrl).origin;
  const dir = await workspace(job.id);
  const { browser, close } = await sandboxBrowser(dir);
  reporter.stop.signal.addEventListener('abort', () => { void browser.close().catch(() => {}); }, { once: true });
  try {
    const context = await browser.newContext({ acceptDownloads: false });
    context.setDefaultTimeout(15_000);
    const landing = signIn ? await signInWith(context, job, reporter) : undefined;
    const visitor = signIn ? await browser.newContext({ acceptDownloads: false }) : undefined;

    const pages = new Map<string, MapPage>();
    const links = new Map<string, { from: string; to: string; label: string }>();
    const queue: { url: string; depth: number; from: string; label: string; signedOut?: boolean }[] = [{ url: job.environment.baseUrl, depth: 0, from: '', label: '' }];
    const queued = new Set([routeOf(job.environment.baseUrl)]);
    // Someone who is signed in does not get to see the login page, so it is opened without the test account.
    const { loginUrl } = job.environment;
    if (visitor && loginUrl && new URL(loginUrl).origin === origin && !queued.has(routeOf(loginUrl))) {
      queue.push({ url: loginUrl, depth: 0, from: '', label: '', signedOut: true });
      queued.add(routeOf(loginUrl));
    }
    // The start page need not have a link to the pages behind the sign-in.
    if (landing && mayOpen(landing, '', origin) && !queued.has(routeOf(landing))) {
      queue.push({ url: landing, depth: 0, from: '', label: '' });
      queued.add(routeOf(landing));
    }
    let truncated = false;
    while (queue.length) {
      reporter.stop.signal.throwIfAborted();
      if (pages.size >= maxPages) { truncated = true; break; }
      const next = queue.shift()!;
      const page = await (next.signedOut ? visitor! : context).newPage();
      const requests = new Map<string, MapPage['requests'][number]>();
      const consoleErrors: string[] = [];
      page.on('response', (r) => {
        const kind = r.request().resourceType();
        if ((kind === 'xhr' || kind === 'fetch') && new URL(r.url()).origin === origin) {
          const entry = { method: r.request().method(), path: routeOf(r.url()), status: r.status() };
          requests.set(`${entry.method} ${entry.path}`, entry);
        }
      });
      page.on('console', (m) => { if (m.type() === 'error' && consoleErrors.length < 50) consoleErrors.push(m.text().slice(0, 1000)); });
      page.on('pageerror', (e) => { if (consoleErrors.length < 50) consoleErrors.push(e.message.slice(0, 1000)); });
      page.on('dialog', (d) => { void d.dismiss().catch(() => {}); });
      try {
        const response = await page.goto(next.url, { waitUntil: 'load', timeout: 30_000 });
        await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
        const url = page.url();
        if (new URL(url).origin !== origin) { reporter.log('system', `Skipped ${next.url}: it leads to another site`); continue; }
        const route = routeOf(url);
        if (next.from && next.from !== route) links.set(`${next.from}>${route}`, { from: next.from, to: route, label: next.label });
        if (pages.has(route)) continue; // a redirect to a page we know
        const found = await inspectPage(page);
        pages.set(route, {
          route, url, title: (await page.title()).slice(0, 500), httpStatus: response?.status() ?? null, depth: next.depth, requiresLogin: visitor && !next.signedOut ? await isProtected(visitor, url, job) : false,
          requests: [...requests.values()].slice(0, 200), consoleErrors, components: found.components,
        });
        reporter.log('system', `${route}: ${found.components.length} components, ${found.links.length} links`);
        const shot = join(dir, 'page.png');
        await page.screenshot({ path: shot });
        await reporter.evidence(shot, `${route.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'home'}.png`);
        if (next.signedOut) continue; // only the page itself
        for (const link of found.links) {
          if (!mayOpen(link.href, link.label, origin)) continue;
          const to = routeOf(link.href);
          if (pages.has(to) || queued.has(to)) { if (to !== route) links.set(`${route}>${to}`, { from: route, to, label: link.label }); continue; }
          if (next.depth >= maxDepth) { truncated = true; continue; }
          queued.add(to);
          queue.push({ url: link.href, depth: next.depth + 1, from: route, label: link.label });
        }
      } catch (e) {
        if (reporter.stop.signal.aborted) throw e;
        reporter.log('system', `Could not open ${next.url}: ${(e as Error).message.split('\n')[0]}`);
      } finally {
        await page.close().catch(() => {});
      }
    }
    if (!pages.size) throw new Error(`No page of ${job.environment.baseUrl} could be opened. See the log.`);
    await reporter.finish({
      outcome: 'completed',
      map: { signedIn: signIn, truncated, pages: [...pages.values()], links: [...links.values()].filter((l) => pages.has(l.from) && pages.has(l.to)) },
    });
  } finally {
    await close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Uses the stored test account in the application's own login form. Returns the address of the page that opens then. */
export async function signInWith(context: BrowserContext, job: Job, reporter: Reporter): Promise<string> {
  const { loginUrl, username, password } = job.environment;
  if (!loginUrl || !username || !password) throw new Error('This environment has no login address or test account.');
  const page = await context.newPage();
  await page.goto(loginUrl);
  const secret = page.locator('input[type=password]:visible').first();
  await secret.waitFor({ timeout: 15_000 }).catch(() => { throw new Error(`The login page ${loginUrl} has no password field.`); });
  const form = page.locator('form', { has: secret });
  const scope = (await form.count()) ? form.first() : page.locator('body');
  await scope.locator('input:visible:not([type=password], [type=checkbox], [type=radio], [type=submit], [type=button], [type=hidden])').first().fill(username);
  await secret.fill(password);
  await secret.press('Enter');
  await secret.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => { throw new Error('Signing in did not work: the login form is still shown. Check the test account of this environment.'); });
  // Some applications hide the form first and change the page a moment later.
  await page.waitForURL((url) => routeOf(url.href) !== routeOf(loginUrl), { timeout: 5_000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  const landing = page.url();
  reporter.log('system', `Signed in as ${username}`);
  await page.close();
  return landing;
}

/** Whether someone who is not signed in is sent to the login page or refused. */
async function isProtected(visitor: BrowserContext, url: string, job: Job): Promise<boolean> {
  const page: Page = await visitor.newPage();
  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
    const login = routeOf(job.environment.loginUrl!);
    return [401, 403].includes(response?.status() ?? 0) || (routeOf(page.url()) === login && routeOf(url) !== login);
  } catch { return false; } finally { await page.close(); }
}
