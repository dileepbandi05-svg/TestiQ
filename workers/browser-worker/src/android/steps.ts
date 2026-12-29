import { setTimeout as pause } from 'node:timers/promises';
import { TimeLimit, type Outcome } from '../services/suite.js';
import type { Variables } from '../services/variables.js';
import { type Appium, AppiumError, type By } from './appium.js';

export interface Step { action: 'tap' | 'long_press' | 'swipe' | 'type' | 'clear' | 'scroll_to' | 'back' | 'restart' | 'picture' | 'see' | 'not_see' | 'equals' | 'contains'; by?: By; target?: string; value?: string }
export interface AndroidDefinition { fresh: boolean; steps: Step[]; timeoutMs: number; record?: 'off' | 'failed' | 'always' }
type Device = Pick<Appium, 'find' | 'scrollTo' | 'click' | 'clear' | 'type' | 'text' | 'back' | 'picture' | 'size' | 'mobile'>;

const NAMES: Record<By, string> = { text: '', part: 'text with ', id: 'id ', description: 'description ', xpath: 'XPath ' };
/** Says what a step does. Values stay as they were written, so that {{password}} is not revealed. */
export function describeStep(s: Step): string {
  const element = `${NAMES[s.by ?? 'text']}"${s.target ?? ''}"`;
  return {
    tap: `Tap ${element}`, long_press: `Hold ${element}`, swipe: `Swipe ${s.value}${s.target ? ` on ${element}` : ''}`, type: `Type "${s.value}" into ${element}`, clear: `Clear ${element}`, scroll_to: `Scroll to ${element}`, back: 'Go back', restart: 'Close the app and open it again', picture: 'Take a picture',
    see: `Should see ${element}`, not_see: `Should not see ${element}`, equals: `${element} should be "${s.value}"`, contains: `${element} should contain "${s.value}"`,
  }[s.action];
}

/** Carries out one step, and waits for what it needs. Throws when that does not come in time. */
export async function perform(device: Device, step: Step, variables: Variables, app: string, limit: number, out: Pick<Outcome, 'files'>, every = 250): Promise<void> {
  const target = variables.fill(step.target ?? '');
  const value = variables.fill(step.value ?? '');
  const by = step.by ?? 'text';
  const until = Date.now() + limit;
  /** Asks again until the answer is not undefined. An element may vanish between finding and using it. */
  const wait = async <T>(ask: () => Promise<T | undefined>): Promise<T | undefined> => {
    for (;;) {
      const answer = await ask().catch((e: unknown) => { if (e instanceof AppiumError && ['stale element reference', 'no such element'].includes(e.code)) return undefined; throw e; });
      if (answer !== undefined) return answer;
      if (Date.now() >= until) return undefined;
      await pause(every);
    }
  };
  const missing = () => new TimeLimit(`${describeStep({ ...step, value: step.value })}: the element did not appear within ${limit / 1000} seconds.`);
  const use = async (act: (id: string) => Promise<unknown>): Promise<void> => {
    if (!await wait(async () => { const id = await device.find(by, target, app); if (id === undefined) return undefined; await act(id); return true; })) throw missing();
  };

  switch (step.action) {
    case 'tap': return use((id) => device.click(id));
    case 'long_press': return use((id) => device.mobile('longClickGesture', { elementId: id, duration: 1000 }));
    case 'swipe': {
      const how = { direction: step.value, percent: 0.75 };
      if (target) return use((id) => device.mobile('swipeGesture', { elementId: id, ...how }));
      // Not from the edges, where Android has gestures of its own.
      const { width, height } = await device.size();
      return device.mobile('swipeGesture', { left: Math.round(width * 0.15), top: Math.round(height * 0.2), width: Math.round(width * 0.7), height: Math.round(height * 0.6), ...how });
    }
    case 'clear': return use((id) => device.clear(id));
    case 'type': return use((id) => device.type(id, value));
    case 'see': return use(async () => {});
    case 'back': return device.back();
    case 'picture': out.files.push({ suffix: `-step-${out.files.length + 1}.png`, data: await device.picture() }); return;
    case 'restart':
      await device.mobile('terminateApp', { appId: app });
      await device.mobile('activateApp', { appId: app });
      return;
    case 'scroll_to':
      if (by === 'xpath') throw new Error('Scrolling to an element does not work with XPath. Use its text, id or description.');
      if (!await wait(async () => (await device.scrollTo(by, target, app)) || undefined)) throw missing();
      return;
    case 'not_see':
      if (!await wait(async () => (await device.find(by, target, app)) === undefined || undefined)) throw new Error(`${describeStep(step)}: it was still there after ${limit / 1000} seconds.`);
      return;
    default: {
      let last: string | undefined;
      const met = await wait(async () => {
        const id = await device.find(by, target, app);
        if (id === undefined) return undefined;
        last = await device.text(id);
        return (step.action === 'equals' ? last === value : last.includes(value)) || undefined;
      });
      if (met) return;
      throw last === undefined ? missing() : new Error(`${describeStep(step)}: it was "${last.slice(0, 500)}".`);
    }
  }
}
