// Builds the sample app with the Android SDK of this computer. Usage: node build.mjs <output.apk>
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT, java = process.env.JAVA_HOME;
if (!sdk || !java) throw new Error('Set ANDROID_HOME and JAVA_HOME.');
const newest = (folder) => join(sdk, folder, readdirSync(join(sdk, folder)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1));
const tools = newest('build-tools'), android = join(newest('platforms'), 'android.jar');
const exe = process.platform === 'win32' ? '.exe' : '';
const work = mkdtempSync(join(tmpdir(), 'sample-app-'));
const at = (...p) => join(work, ...p);
const run = (program, ...args) => execFileSync(program, args, { stdio: ['ignore', 'ignore', 'inherit'] });
const jar = (name, main, ...args) => run(join(java, 'bin', `java${exe}`), '-cp', join(tools, 'lib', name), main, ...args);
const source = (...p) => join(import.meta.dirname, ...p);
try {
  run(join(tools, `aapt2${exe}`), 'compile', '--dir', source('res'), '-o', at('res.zip'));
  run(join(tools, `aapt2${exe}`), 'link', '-o', at('app.apk'), '-I', android, '--manifest', source('AndroidManifest.xml'), '--java', at('gen'), at('res.zip'));
  run(join(java, 'bin', `javac${exe}`), '-nowarn', '--release', '11', '-cp', android, '-d', at('classes'), at('gen', 'test', 'iq', 'sample', 'R.java'), source('java', 'Main.java'));
  const classes = readdirSync(at('classes', 'test', 'iq', 'sample')).map((f) => at('classes', 'test', 'iq', 'sample', f));
  jar('d8.jar', 'com.android.tools.r8.D8', '--min-api', '26', '--lib', android, '--output', work, ...classes);
  run(join(java, 'bin', `jar${exe}`), 'uf', at('app.apk'), '-C', work, 'classes.dex');
  run(join(tools, `zipalign${exe}`), '-f', '4', at('app.apk'), at('aligned.apk'));
  run(join(java, 'bin', `keytool${exe}`), '-genkeypair', '-keystore', at('key.p12'), '-storepass', 'sample', '-alias', 'sample', '-keyalg', 'RSA', '-validity', '10000', '-dname', 'CN=sample');
  jar('apksigner.jar', 'com.android.apksigner.ApkSignerTool', 'sign', '--ks', at('key.p12'), '--ks-pass', 'pass:sample', at('aligned.apk'));
  cpSync(at('aligned.apk'), process.argv[2]);
} finally { rmSync(work, { recursive: true, force: true }); }
