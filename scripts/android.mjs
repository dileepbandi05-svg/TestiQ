// Offers an Android device to TEST IQ until this window is closed. The device cannot run in a container on Windows or macOS,
// so an emulator and Appium run here, and the container android-worker uses them. Only this computer can reach Appium.
// Usage: node scripts/android.mjs [--install] [--headless] [--phone [serial]] [--pair <address>] [--wifi <address>]
import { execFileSync, execSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as pause } from 'node:timers/promises';

const LOG = join(tmpdir(), 'testiq-emulator.log');
const AVD = 'testiq', EMULATOR_PORT = 5580, APPIUM_PORT = 4723;
const IMAGE = `system-images;android-35;default;${process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64'}`;
const windows = process.platform === 'win32';
const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const stop = (message) => { console.error(`\n${message}`); process.exit(1); };
// Batch files need a shell. A quoted name without its folder would make npm look for itself in the current folder. Everything passed to them here is fixed text or a folder of this computer.
const quoted = (file, list) => [isAbsolute(file) ? `"${file}"` : file, ...list.map((a) => `"${a}"`)].join(' ');
const batch = (file, list, options) => windows ? execSync(quoted(file, list), options) : execFileSync(file, list, options);

const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, windows && join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk'), join(homedir(), 'Android', 'Sdk'), join(homedir(), 'Library', 'Android', 'sdk')]
  .find((p) => p && existsSync(join(p, 'cmdline-tools', 'latest')) || p && existsSync(join(p, 'platform-tools')));
if (!sdk) stop('The Android SDK was not found. Install Android Studio with its command-line tools, or set ANDROID_HOME.');
const exe = windows ? '.exe' : '', bat = windows ? '.bat' : '';
const tool = { adb: join(sdk, 'platform-tools', `adb${exe}`), emulator: join(sdk, 'emulator', `emulator${exe}`), sdk: join(sdk, 'cmdline-tools', 'latest', 'bin', `sdkmanager${bat}`), avd: join(sdk, 'cmdline-tools', 'latest', 'bin', `avdmanager${bat}`) };
const npm = (list, options) => batch('npm', list, options);
const appiumFile = () => join(npm(['root', '-g'], { encoding: 'utf8' }).trim(), 'appium', 'index.js');
const appiumRun = (file, ...list) => execFileSync(process.execPath, [file, ...list], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

if (has('--install')) {
  // sdkmanager shows Google's licence terms and asks for them, unless they were accepted on this computer before.
  batch(tool.sdk, ['--install', 'platform-tools', 'emulator', IMAGE], { stdio: 'inherit' });
  if (!existsSync(appiumFile())) npm(['install', '-g', 'appium@3'], { stdio: 'inherit' });
  if (!JSON.parse(appiumRun(appiumFile(), 'driver', 'list', '--installed', '--json')).uiautomator2) execFileSync(process.execPath, [appiumFile(), 'driver', 'install', 'uiautomator2'], { stdio: 'inherit' });
}
const after = (name) => { const value = args[args.indexOf(name) + 1]; return has(name) && value && !value.startsWith('--') ? value : undefined; };
/** The address that the phone shows, for example 192.168.1.20:37123. */
const address = (name) => /^[\w.-]+:\d{1,5}$/.test(after(name) ?? '') ? after(name) : stop(`Enter the address that the phone shows, for example: ${name} 192.168.1.20:37123`);
const wifi = has('--wifi') && address('--wifi');
const phone = has('--phone') || has('--wifi') || has('--pair');
const appium = appiumFile();
const missing = [
  !existsSync(tool.adb) && 'Android platform tools', !phone && !existsSync(tool.emulator) && 'Android emulator', !phone && !existsSync(join(sdk, ...IMAGE.split(';'), 'system.img')) && 'Android 15 system image',
  !existsSync(appium) && 'Appium',
].filter(Boolean);
if (missing.length) stop(`Missing: ${missing.join(', ')}.\nRun this once with --install to download it (about 1.5 GB).`);

const envFile = join(import.meta.dirname, '..', process.env.QORVEX_ENV_FILE ?? '.env');
const token = existsSync(envFile) && /^QORVEX_WORKER_TOKEN=(.+)$/m.exec(readFileSync(envFile, 'utf8'))?.[1].trim();
if (!token) stop('TEST IQ is not set up in this folder yet. See README.md.');
// Only who knows the worker token knows this address. The Android worker derives the same.
const path = `/${createHash('sha256').update(`appium:${token}`).digest('hex')}`;

const adb = (...list) => execFileSync(tool.adb, list, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const devices = () => adb('devices').split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((l) => l[1]);
/** adb says in words whether it worked, not always with its exit code. */
const network = (...list) => { try { return execFileSync(tool.adb, list, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).trim(); } catch (e) { return `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message; } };
if (has('--pair')) {
  const to = address('--pair');
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const code = (await ask.question('The code with six digits that the phone shows: ')).trim();
  ask.close();
  if (!/^\d{6}$/.test(code)) stop('The code has six digits.');
  const said = network('pair', to, code);
  if (!/Successfully paired/i.test(said)) stop(`The phone was not paired: ${said}\nThe address and the code change each time the phone shows them. Both devices must be in the same network.`);
  console.log('Paired. Now start with --wifi and the address on the page "Wireless debugging" of the phone. It is not the address used for pairing.');
  process.exit(0);
}
const connect = () => { const said = network('connect', wifi); return /^(already )?connected to/m.test(said) ? '' : said; };
const children = [];
let closing = false;
const close = (code) => {
  if (closing) return;
  closing = true;
  if (!phone) try { adb('-s', serial, 'emu', 'kill'); } catch { /* It is closed already. */ }
  if (wifi) network('disconnect', wifi);
  for (const child of children) if (child !== emulator) child.kill();
  setTimeout(() => process.exit(code), 3000);
};
let serial = `emulator-${EMULATOR_PORT}`, emulator;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { console.log('Stopping'); close(0); });

if (wifi) {
  const problem = connect();
  if (problem) stop(`The phone cannot be reached: ${problem}\nIs "Wireless debugging" on, and is this computer paired with it (--pair)?`);
  serial = wifi;
  for (let i = 0; !devices().some(([id, state]) => id === wifi && state === 'device'); i++) { if (i > 20) stop('The phone is connected but not ready. Allow this computer on its screen.'); await pause(500); }
  // Wireless connections break, for example when the phone sleeps.
  let lost = false;
  setInterval(() => {
    if (closing || devices().some(([id, state]) => id === wifi && state === 'device')) return;
    if (!lost) console.log('The connection to the phone was lost. Trying again.');
    network('disconnect', wifi);
    lost = !!connect();
    if (!lost) console.log('Connected again.');
  }, 10_000).unref();
} else if (phone) {
  const wanted = after('--phone');
  const ready = devices().filter(([id, state]) => state === 'device' && !id.startsWith('emulator-'));
  const found = wanted ? ready.find(([id]) => id === wanted) : ready.length === 1 ? ready[0] : undefined;
  if (!found) stop(ready.length ? `Choose one: --phone <serial>. Connected: ${ready.map(([id]) => id).join(', ')}` : 'No phone is ready. Turn on USB debugging, connect the phone, and allow this computer on its screen.');
  serial = found[0];
} else {
  if (devices().some(([id]) => id === serial)) stop('The emulator is already running. Close the other window of start-android first.');
  const avds = execFileSync(tool.emulator, ['-list-avds'], { encoding: 'utf8' }).split(/\r?\n/);
  if (!avds.includes(AVD)) {
    console.log('Creating the emulator (once)');
    batch(tool.avd, ['create', 'avd', '-n', AVD, '-k', IMAGE, '-d', 'pixel_6'], { stdio: ['ignore', 'ignore', 'inherit'] });
    const file = join(process.env.ANDROID_AVD_HOME ?? join(process.env.ANDROID_USER_HOME ?? join(homedir(), '.android'), 'avd'), `${AVD}.avd`, 'config.ini');
    const settings = { 'hw.ramSize': '1536', 'disk.dataPartition.size': '3G', 'hw.keyboard': 'yes', 'hw.camera.back': 'none', 'hw.camera.front': 'none' };
    const kept = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim() && !(l.split('=')[0].trim() in settings));
    writeFileSync(file, [...kept, ...Object.entries(settings).map(([k, v]) => `${k}=${v}`), ''].join('\n'));
  }
  const log = openSync(LOG, 'w');
  console.log('Starting the Android emulator. This takes about a minute.');
  emulator = spawn(tool.emulator, ['-avd', AVD, '-port', String(EMULATOR_PORT), '-no-audio', '-no-boot-anim', '-no-snapshot', ...(has('--headless') ? ['-no-window'] : [])], { stdio: ['ignore', log, log] });
  children.push(emulator);
  emulator.on('error', (e) => { console.error(e.message); close(1); });
  emulator.on('exit', () => { if (!closing) { console.log('The emulator was closed.'); close(0); } });
  const until = Date.now() + 5 * 60_000;
  for (;;) {
    if (closing) break;
    if (Date.now() > until) { console.error(`The emulator did not start within five minutes. Close other programs to free memory, and try again. Its messages: ${LOG}`); close(1); break; }
    let booted = ''; try { booted = adb('-s', serial, 'shell', 'getprop', 'sys.boot_completed'); } catch { /* not yet */ }
    if (booted === '1') break;
    await pause(1000);
  }
}

if (!closing) {
  const server = spawn(process.execPath, [appium, 'server', '--address', '127.0.0.1', '--port', String(APPIUM_PORT), '--base-path', path, '--log-level', 'error', '--log-no-colors',
    '--default-capabilities', JSON.stringify({ 'appium:udid': serial })], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk } });
  children.push(server);
  server.on('exit', () => { if (!closing) { console.error('Appium stopped. Is another program using port 4723?'); close(1); } });
  for (let i = 0; i < 120 && !closing; i++) {
    const ok = await fetch(`http://127.0.0.1:${APPIUM_PORT}${path}/status`).then((r) => r.ok, () => false);
    if (ok) { console.log(`\nReady: ${serial}. Keep this window open while Android tests run. Ctrl+C stops it.`); break; }
    await pause(500);
  }
}
