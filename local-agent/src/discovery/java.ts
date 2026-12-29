import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join, relative, sep } from 'node:path';
import { readJava } from '../../../backend/src/api-framework/java-source.js';
import { finish, start } from '../execution/processes.js';
import type { FoundTest } from '../protocol.js';

const WINDOWS = process.platform === 'win32';
const TESTS = 'api/src/test/java/tests';
export const hasJava = (root: string): boolean => existsSync(join(root, 'api', 'pom.xml'));

/** Java and Maven as installed on this computer. */
export function javaPath(): string | undefined {
  const name = WINDOWS ? 'java.exe' : 'java';
  const home = process.env['JAVA_HOME'];
  return [...(home ? [join(home, 'bin', name)] : []), ...(process.env['PATH'] ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, name))].find(existsSync);
}
export function mavenHome(): string | undefined {
  const found = (process.env['PATH'] ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, WINDOWS ? 'mvn.cmd' : 'mvn')).filter(existsSync).map((file) => dirname(dirname(realpathSync(file))));
  return [process.env['MAVEN_HOME'], process.env['M2_HOME'], ...found].find((home) => home && launcher(home));
}
function launcher(home: string): string | undefined {
  try { const jar = readdirSync(join(home, 'boot')).find((f) => /^plexus-classworlds-.*\.jar$/.test(f)); return jar && join(home, 'boot', jar); } catch { return undefined; }
}

/** The command that `mvn` itself starts. Started directly, it needs no shell on Windows either. */
export function maven(root: string, args: string[]): [string, string[]] {
  const java = javaPath();
  if (!java) throw new Error('Java was not found. Install a JDK, version 17 or newer, and restart the editor.');
  const home = mavenHome();
  if (!home) throw new Error('Maven was not found. Install Apache Maven 3.9 or newer, add its bin folder to PATH and restart the editor.');
  return [java, ['-classpath', launcher(home)!, `-Dclassworlds.conf=${join(home, 'bin', 'm2.conf')}`, `-Dmaven.home=${home}`, `-Dlibrary.jansi.path=${join(home, 'lib', 'jansi-native')}`, `-Dmaven.multiModuleProjectDirectory=${join(root, 'api')}`,
    'org.codehaus.plexus.classworlds.launcher.Launcher', '-B', '-ntp', ...args]];
}

export async function checkJava(root: string): Promise<{ java: string | null; maven: string | null }> {
  const java = javaPath();
  const version = java ? /version "([^"]+)"/.exec((await finish(start(java, ['-version'], root), undefined, 1)).err)?.[1] ?? null : null;
  const home = mavenHome();
  const core = home && readdirSync(join(home, 'lib')).find((f) => /^maven-core-.*\.jar$/.test(f));
  return { java: version, maven: core ? core.slice('maven-core-'.length, -'.jar'.length) : null };
}

/** TestNG tests, read from the source, so that a file that does not compile yet is no obstacle. Rows of data show up when they run. */
export function discoverJava(root: string): FoundTest[] {
  const folder = join(root, ...TESTS.split('/'));
  if (!existsSync(folder)) return [];
  const base = new Map<string, ReturnType<typeof readJava>>();
  return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('Test.java')).map((e) => join(e.parentPath, e.name)).sort().flatMap((path) => {
    const file = relative(root, path).split(sep).join('/');
    const java = readJava(readFileSync(path, 'utf8'));
    let { tests } = java;
    if (!tests.length && java.base) { // keyword tables and feature files: the test itself is in the framework
      if (!base.has(java.base)) { const own = join(root, 'api/src/test/java/framework', `${java.base}.java`); base.set(java.base, readJava(existsSync(own) ? readFileSync(own, 'utf8') : '')); }
      tests = base.get(java.base)!.tests.map((t) => ({ ...t, line: 1 }));
    }
    return tests.map((t): FoundTest => ({ engine: 'java', file, line: t.line, title: t.title, tags: t.groups }));
  });
}
