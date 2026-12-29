import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job, Reporter } from '../api.js';
import { env, serve } from '../serve.js';
import { eachTest } from '../services/suite.js';
import { Variables } from '../services/variables.js';
import { Appium } from './appium.js';
import { DeviceLog } from './device-log.js';
import { type AndroidDefinition, describeStep, perform } from './steps.js';

// Runs Android tests on the emulator or phone that scripts/android.mjs offers on the computer that runs TestiQ.
// Its address contains a secret made from the worker token, so that nothing else on the computer can use the device through it.
const APPIUM = `${(process.env['QORVEX_APPIUM_URL'] ?? 'http://host.docker.internal:4723').replace(/\/$/, '')}/${createHash('sha256').update(`appium:${env('QORVEX_WORKER_TOKEN')}`).digest('hex')}`;
const NOT_STARTED = 'Android is not started on this computer. Start it with "start-android.cmd" in the folder of TestiQ, wait until it says "Ready", and run the tests again.';
const FOREGROUND = 4;

async function runAndroid(job: Job, reporter: Reporter): Promise<void> {
  if (!await Appium.ready(APPIUM)) throw new Error(NOT_STARTED);
  const app = job.settings.app as { name: string; package: string | null; fileName: string | null };
  const device = new Appium(APPIUM, reporter.stop.signal);
  try {
    reporter.log('system', app.package ? `Opening ${app.package}` : `Installing ${app.fileName}`);
    await device.open({
      'appium:newCommandTimeout': 120, 'appium:autoGrantPermissions': true, 'appium:disableWindowAnimation': true,
      // An older or differently signed build is replaced.
      ...(app.package ? { 'appium:autoLaunch': false } : { 'appium:app': await reporter.appLink(), 'appium:enforceAppInstall': true, 'appium:allowTestPackages': true }),
    }).catch((e: Error) => { throw new Error(`The app could not be opened: ${e.message}`); });
    const caps = device.capabilities;
    const id: string | undefined = app.package ?? caps['appPackage'] ?? caps['appium:appPackage'];
    if (!id) throw new Error('The package of the app could not be read.');
    if (app.package && !await device.mobile('isAppInstalled', { appId: id })) throw new Error(`${id} is not installed on the device. Upload its APK, or install it there.`);
    const label = `Android ${caps['platformVersion'] ?? caps['appium:platformVersion'] ?? ''}, ${caps['deviceModel'] ?? caps['appium:deviceModel'] ?? caps['deviceName'] ?? 'device'}`;
    reporter.log('system', `${id} on ${label}`);

    const variables = new Variables(job);
    await eachTest<AndroidDefinition>(job, reporter, label, async ({ definition }, out) => {
      await device.mobile('terminateApp', { appId: id });
      if (definition.fresh) {
        await device.mobile('clearApp', { appId: id });
        // Clearing also takes back the permissions. An app that asks for none is refused here.
        await device.mobile('changePermissions', { action: 'grant', appPackage: id, permissions: 'all' }).catch(() => {});
      }
      const log = new DeviceLog(id);
      await device.log(); // what was before does not belong to this test
      const record = definition.record ?? 'failed';
      const filming = record !== 'off' && await device.startVideo().then(() => true, (e: Error) => { if (!reporter.stop.signal.aborted) reporter.log('stderr', `No video: ${e.message}`); return false; });
      await device.mobile('activateApp', { appId: id });
      let failure: unknown;
      try {
        for (const step of definition.steps) {
          const started = Date.now();
          const done = { title: describeStep(step), durationMs: 0 };
          try {
            await perform(device, step, variables, id, definition.timeoutMs, out);
          } catch (e) {
            out.steps.push({ ...done, durationMs: Date.now() - started, error: e instanceof Error ? e.message : String(e) });
            throw e;
          }
          out.steps.push({ ...done, durationMs: Date.now() - started });
        }
      } catch (e) { failure = e; }
      if (reporter.stop.signal.aborted) throw failure;
      const state = await device.mobile('queryAppState', { appId: id }).catch(() => FOREGROUND) as number;
      if (failure) out.files.push({ suffix: '-elements.txt', text: await device.source().catch((f: Error) => f.message) });
      out.files.push({ suffix: '-screen.png', data: await device.picture().catch(() => Buffer.alloc(0)) });
      log.add(await device.log().catch((e: Error) => { reporter.log('stderr', `The log of the device could not be read: ${e.message}`); return []; }));
      const crash = log.crash();
      if (crash) {
        out.files.push({ suffix: '-crash.txt', text: crash.text });
        const message = `The app has crashed: ${crash.title.slice(0, 500)}`;
        // Also when every step passed, because a crash is never fine.
        if (!failure) out.steps.push({ title: 'The app keeps running', durationMs: 0, error: message });
        failure = new Error(failure instanceof Error ? `${message}\n${failure.message}` : message);
      } else if (failure instanceof Error && state < FOREGROUND) failure.message += ' The app is not open any more. It was closed or has crashed.';
      if (failure) out.files.push({ suffix: '-device-log.txt', text: log.text() || 'The app wrote nothing.' });
      if (filming) {
        const video = await device.stopVideo().catch((e: Error) => { reporter.log('stderr', `No video: ${e.message}`); return Buffer.alloc(0); });
        if (failure || record === 'always') out.files.push({ suffix: '-video.mp4', data: video });
      }
      out.files = out.files.filter((f) => f.data?.length !== 0);
      if (failure) throw failure;
    });
  } finally {
    await device.close();
  }
}

const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string };
const id = await serve({
  kind: 'android', version, capabilities: async () => ({ ready: await Appium.ready(APPIUM) }),
  handlers: { 'android.run': runAndroid }, secrets: (job) => Object.values(job.secrets ?? {}),
});
console.log(`Worker ${id} is ready (Android tests)`);
