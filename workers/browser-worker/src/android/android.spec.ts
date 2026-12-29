import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TimeLimit } from '../services/suite.js';
import { Variables } from '../services/variables.js';
import { AppiumError, locator, selector } from './appium.js';
import { DeviceLog } from './device-log.js';
import { describeStep, perform, type Step } from './steps.js';

const variables = new Variables({ environment: { name: '', baseUrl: '', loginUrl: null, username: 'asha', password: 'S3cret' } });
/** A screen whose texts the test sets. */
const device = (screen: Record<string, string>) => {
  const done: string[] = [];
  return {
    done, screen,
    find: async (_by: string, target: string) => target in screen ? target : undefined, scrollTo: async (_by: string, target: string) => target in screen,
    click: async (id: string) => { done.push(`tap ${id}`); }, clear: async () => {}, type: async (id: string, text: string) => { done.push(`${id}=${text}`); }, text: async (id: string) => screen[id]!,
    back: async () => {}, picture: async () => Buffer.from('p'), size: async () => ({ width: 1000, height: 2000 }), mobile: async (command: string, args?: object) => { done.push(args ? `${command} ${JSON.stringify(args)}` : command); },
  };
};
const run = (d: ReturnType<typeof device>, step: Step, limit = 60, out = { files: [] as { suffix: string }[] }) => perform(d as never, step, variables, 'com.x', limit, out, 10);

test('text from a test cannot change the search for an element', () => {
  assert.equal(selector('text', 'a").clickable(true).text("b\\', 'com.x'), 'new UiSelector().text("a\\").clickable(true).text(\\"b\\\\")');
  assert.equal(selector('id', 'login', 'com.x'), 'new UiSelector().resourceId("com.x:id/login")');
  assert.equal(selector('id', 'android:id/button1', 'com.x'), 'new UiSelector().resourceId("android:id/button1")');
  assert.deepEqual(locator('xpath', '//a', 'com.x'), { using: 'xpath', value: '//a' });
});

test('steps use values, but their description does not reveal them', async () => {
  const d = device({ field: '' });
  const step: Step = { action: 'type', by: 'id', target: 'field', value: '{{password}}' };
  await run(d, step);
  assert.deepEqual(d.done, ['field=S3cret']);
  assert.equal(describeStep(step), 'Type "{{password}}" into id "field"');
});

test('steps wait for their element, and explain what is wrong', async () => {
  const d = device({});
  setTimeout(() => { d.screen['late'] = 'Hello'; }, 30);
  await run(d, { action: 'equals', by: 'text', target: 'late', value: 'Hello' }, 500);
  await assert.rejects(run(d, { action: 'tap', by: 'text', target: 'never' }), (e) => e instanceof TimeLimit && /did not appear/.test(e.message));
  await assert.rejects(run(d, { action: 'contains', by: 'text', target: 'late', value: 'Bye' }), /it was "Hello"/);
  await assert.rejects(run(d, { action: 'not_see', by: 'text', target: 'late' }), /still there/);
  await run(d, { action: 'not_see', by: 'text', target: 'gone' });
});

test('an element that is replaced while it is used is looked for again; other faults are not hidden', async () => {
  const d = device({ b: '' });
  let times = 0;
  d.click = async () => { if (++times < 3) throw new AppiumError('stale element reference', 'old'); };
  await run(d, { action: 'tap', by: 'text', target: 'b' }, 500);
  assert.equal(times, 3);
  d.click = async () => { throw new AppiumError('unknown error', 'broken'); };
  await assert.rejects(run(d, { action: 'tap', by: 'text', target: 'b' }), /broken/);
});

test('a swipe goes over the element or the middle of the screen', async () => {
  const d = device({ card: '' });
  await run(d, { action: 'swipe', value: 'left', by: 'id', target: 'card' });
  await run(d, { action: 'swipe', value: 'up' });
  assert.deepEqual(d.done, ['swipeGesture {"elementId":"card","direction":"left","percent":0.75}', 'swipeGesture {"left":150,"top":400,"width":700,"height":1200,"direction":"up","percent":0.75}']);
  assert.equal(describeStep({ action: 'swipe', value: 'up' }), 'Swipe up');
  assert.equal(describeStep({ action: 'swipe', value: 'left', by: 'id', target: 'card' }), 'Swipe left on id "card"');
});

const line = (pid: number, level: string, tag: string, text: string) => `12-24 10:00:00.123  ${pid}  ${pid} ${level} ${tag}: ${text}`;
const START = line(500, 'I', 'ActivityManager', 'Start proc 900:com.x/u0a1 for next-top-activity {com.x/com.x.Main}');
test('the log keeps the lines of one app only, and knows why it crashed', () => {
  const log = new DeviceLog('com.x');
  log.add([line(77, 'I', 'Bank', 'secret of another app'), START, '--------- beginning of crash', line(900, 'I', 'Main', 'hello: world')]);
  assert.equal(log.crash(), undefined);
  assert.equal(log.text(), line(900, 'I', 'Main', 'hello: world'));
  log.add(['FATAL EXCEPTION: main', 'Process: com.x, PID: 900', 'java.lang.IllegalStateException: broken', '\tat com.x.Main.run(Main.java:7)'].map((t) => line(900, 'E', 'AndroidRuntime', t)));
  assert.equal(log.crash()!.title, 'java.lang.IllegalStateException: broken');
  assert.match(log.crash()!.text, /Main\.java:7/);
});
test('a crash of another app is not blamed on this one', () => {
  const log = new DeviceLog('com.x');
  log.add([START, line(901, 'E', 'AndroidRuntime', 'FATAL EXCEPTION: main'), line(901, 'E', 'AndroidRuntime', 'Process: com.x.other, PID: 901'), line(901, 'E', 'AndroidRuntime', 'java.lang.Error: other'),
    line(901, 'F', 'libc', 'Fatal signal 11 (SIGSEGV), code 1'), line(500, 'E', 'ActivityManager', 'ANR in com.x.other (com.x.other/.Main)')]);
  assert.equal(log.crash(), undefined);
  assert.equal(log.text(), '');
});
test('native crashes and an app that hangs are found', () => {
  const native = new DeviceLog('com.x'), stuck = new DeviceLog('com.x');
  native.add([START, line(900, 'F', 'libc', 'Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0 in tid 900 (com.x), pid 900 (com.x)')]);
  assert.equal(native.crash()!.title, 'Fatal signal 11 (SIGSEGV)');
  stuck.add([START, line(500, 'E', 'ActivityManager', 'ANR in com.x (com.x/.Main)')]);
  assert.match(stuck.crash()!.title, /did not react/);
});
