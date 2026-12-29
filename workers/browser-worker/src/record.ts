import { rm } from 'node:fs/promises';
import type { BrowserContext, Page } from '@playwright/test';
import { io } from 'socket.io-client';
import type { Job, Reporter } from './api.js';
import { describe, literal, portable, script, testSteps, type Step } from './recording.js';
import { sandboxBrowser, workspace } from './sandbox.js';

type Sink = (page: Page, action: { name: string; selector?: string }, code: string) => void;
/** Playwright's own recorder, used by its command-line tools. Not a public API, so the Playwright version is pinned. */
type RecordingContext = BrowserContext & {
  _startRecording(params: { language: string }, sink: { actionAdded: Sink; actionUpdated: Sink; signalAdded: Sink }): Promise<void>;
  _stopRecording(): Promise<void>;
};
type Input =
  | { type: 'mouse'; action: 'move' | 'down' | 'up'; x: number; y: number; button?: 'left' | 'right' | 'middle'; clicks?: number }
  | { type: 'wheel'; dx: number; dy: number } | { type: 'key'; action: 'down' | 'up'; key: string } | { type: 'text'; text: string }
  | { type: 'navigate'; url: string } | { type: 'back' } | { type: 'reload' } | { type: 'account'; field: 'username' | 'password' }
  | { type: 'assert'; kind: 'visible' | 'text' | 'value'; x: number; y: number } | { type: 'undo' } | { type: 'refresh' } | { type: 'stop' };

const IDLE_MINUTES = 15;
/** Playwright's recorder holds a click back for half a second, in case it becomes a double click. */
const CLICK_SETTLES = 1_000;
const dedent = (code: string) => {
  const lines = code.replace(/^\n+|\s+$/g, '').split('\n');
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length));
  return lines.map((l) => l.slice(indent)).join('\n');
};

/** Shows a browser to the person who asked for it, passes on their mouse and keyboard, and writes down what they do. */
export async function record(job: Job, reporter: Reporter): Promise<void> {
  const { startUrl, width, height } = job.settings as { startUrl: string; width: number; height: number };
  const dir = await workspace(job.id);
  const { browser, close } = await sandboxBrowser(dir);
  const socket = io(reporter.url, { path: '/api/live', transports: ['websocket'], auth: { jobId: job.id, jobToken: job.token } });
  const steps: Step[] = [];
  const passwordFields = new Set<string>();
  let page!: Page;
  let frame: { data: Buffer; width: number; height: number } | undefined;
  /** The page is shown only when input is accepted. Otherwise a quick first click is lost. */
  let listening = false;
  let lastUse = Date.now();
  let lastClick = 0;
  let end!: () => void;
  const stopped = new Promise<void>((resolve) => { end = resolve; });
  reporter.stop.signal.addEventListener('abort', end, { once: true });
  const idle = setInterval(() => { if (Date.now() - lastUse > IDLE_MINUTES * 60_000) { reporter.log('system', `Stopped after ${IDLE_MINUTES} minutes without input`); end(); } }, 10_000);

  const show = () => socket.emit('recording', {
    url: reporter.redact(page.url()), code: reporter.redact(script(steps)), steps: steps.map((s) => reporter.redact(describe(s.name, s.code))),
  });
  const add = (name: string, code: string) => { steps.push({ name, code: dedent(code) }); show(); };

  try {
    const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: false, baseURL: job.environment.baseUrl }) as RecordingContext;
    context.setDefaultTimeout(10_000);
    const attach = async (next: Page) => {
      page = next;
      next.on('framenavigated', (f) => { if (f === next.mainFrame() && next === page) show(); });
      next.on('close', () => { const rest = context.pages(); if (next === page && rest.length) { page = rest.at(-1)!; show(); } });
      await next.screencast.start({ size: { width, height }, quality: 60, onFrame: ({ data, viewportWidth, viewportHeight }) => {
        if (next !== page) return;
        frame = { data, width: viewportWidth, height: viewportHeight };
        if (listening) socket.volatile.emit('frame', frame);
      } }).catch(() => {});
    };
    await attach(await context.newPage());
    context.on('page', (next) => { void attach(next); });
    await page.goto(startUrl);
    steps.push({ name: 'navigate', code: portable(`await page.goto(${literal(startUrl)});`, job.environment, false) });

    const write = (code: string, action: { name: string; selector?: string }) =>
      portable(dedent(code), job.environment, action.name === 'fill' && passwordFields.has(action.selector ?? ''));
    // Opening and closing the locator picker first creates the recorder without its own toolbar in the page.
    const picker = page.pickLocator().catch(() => {});
    await page.cancelPickLocator();
    await picker;
    await context._startRecording({ language: 'playwright-test' }, {
      actionAdded: (from, action, code) => {
        if (!code.trim() || action.name === 'openPage' || action.name === 'closePage') return;
        const step: Step = { name: action.name, code: write(code, action) };
        steps.push(step);
        show();
        if (action.name !== 'fill' || !action.selector) return;
        // The first letter arrives before the rest, so the field's type is known by the time the password is complete.
        from.locator(action.selector).getAttribute('type', { timeout: 2_000 }).then((type) => {
          if (type?.toLowerCase() !== 'password') return;
          passwordFields.add(action.selector!);
          step.code = portable(step.code, job.environment, true);
          show();
        }).catch(() => {});
      },
      actionUpdated: (_, action, code) => { const last = steps.at(-1); if (last && code.trim()) { last.code = write(code, action); show(); } },
      signalAdded: (_, __, code) => { const last = steps.at(-1); if (last && code.trim() && !last.name.startsWith('assert')) { last.code = write(code, { name: last.name }); show(); } },
    });

    /** Waits until the last click is written down, so that the next step comes after it. */
    const settled = () => new Promise((resolve) => setTimeout(resolve, Math.max(0, lastClick + CLICK_SETTLES - Date.now())));
    const handle = async (input: Input): Promise<void> => {
      if (input.type === 'refresh') { show(); if (frame) socket.emit('frame', frame); return; }
      lastUse = Date.now();
      const { username, password } = job.environment;
      switch (input.type) {
        case 'mouse':
          await page.mouse.move(input.x, input.y);
          if (input.action !== 'move') await page.mouse[input.action]({ button: input.button, clickCount: input.clicks });
          if (input.action === 'up') lastClick = Date.now();
          return;
        case 'wheel': return page.mouse.wheel(input.dx, input.dy);
        case 'key': return page.keyboard[input.action](input.key);
        case 'text': return page.keyboard.insertText(input.text);
        case 'account': { const value = input.field === 'password' ? password : username; if (value) await page.keyboard.insertText(value); return; }
        case 'navigate': {
          await settled();
          const url = new URL(input.url, page.url());
          if (!/^https?:$/.test(url.protocol)) return;
          await page.goto(url.href);
          return;
        }
        case 'back': await page.goBack(); return;
        case 'reload': await page.reload(); return;
        case 'assert': await settled(); return assertAt(input);
        case 'undo': await settled(); if (steps.length > 1) { steps.pop(); show(); } return;
        case 'stop': await settled(); end(); return;
      }
    };
    const assertAt = async ({ kind, x, y }: { kind: 'visible' | 'text' | 'value'; x: number; y: number }) => {
      const mark = 'data-qorvex-pick';
      const marked = await page.evaluate(([px, py, name]) => { const e = document.elementFromPoint(px, py); e?.setAttribute(name, ''); return !!e; }, [x, y, mark] as const);
      if (!marked) return;
      const picked = page.locator(`[${mark}]`);
      try {
        const target = `page.${String(await picked.normalize())}`;
        if (kind === 'visible') add('assertVisible', `await expect(${target}).toBeVisible();`);
        else if (kind === 'text') add('assertText', portable(`await expect(${target}).toContainText(${literal((await picked.innerText()).trim().slice(0, 500))});`, job.environment, false));
        else {
          if ((await picked.getAttribute('type'))?.toLowerCase() === 'password') return;
          add('assertValue', portable(`await expect(${target}).toHaveValue(${literal(await picked.inputValue())});`, job.environment, false));
        }
      } finally {
        await picked.evaluate((e, name) => e.removeAttribute(name), mark).catch(() => {});
      }
    };
    // In order, so that a click never overtakes the typing before it.
    let queue: Promise<void> = Promise.resolve();
    socket.on('input', (input: Input) => {
      queue = queue.then(() => handle(input)).catch((e: Error) => { if (!reporter.stop.signal.aborted) reporter.log('system', e.message.split('\n')[0]!); });
    });
    listening = true;
    reporter.log('system', `Recording ${startUrl}`);
    show();
    if (frame) socket.emit('frame', frame);
    await Promise.race([stopped, new Promise<void>((resolve) => { browser.once('disconnected', () => resolve()); })]);
    if (reporter.stop.signal.aborted) return;
    await queue;
    await context._stopRecording();
    await reporter.finish({ outcome: 'completed', recording: { code: script(steps), actions: testSteps(steps) } });
  } finally {
    clearInterval(idle);
    socket.disconnect();
    await close();
    await rm(dir, { recursive: true, force: true });
  }
}
