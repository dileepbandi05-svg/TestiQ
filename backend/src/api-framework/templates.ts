import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { SUITES } from './checks.js';
import { suiteXml } from './suite.js';

export { suiteXml };

export interface ApiFramework { cucumber: boolean; threads: number }

const ROOT = join(import.meta.dirname, '..', '..', '..', 'rest-framework');
const part = (name: string): Map<string, string> => new Map(readdirSync(join(ROOT, name), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
  const file = join(e.parentPath, e.name);
  return [`api/${relative(join(ROOT, name), file).split(sep).join('/')}`, readFileSync(file, 'utf8').replaceAll('\r\n', '\n')] as const;
}).sort());

/** What a project with these choices starts with. */
export function templateFiles(f: ApiFramework): Map<string, string> {
  const files = part('core');
  const bdd = part('bdd');
  const dependencies = bdd.get('api/dependencies.xml')!;
  bdd.delete('api/dependencies.xml');
  if (f.cucumber) for (const [path, content] of bdd) files.set(path, content);
  files.set('api/pom.xml', files.get('api/pom.xml')!.replace('    <!-- bdd -->\n', f.cucumber ? dependencies : ''));
  for (const name of ['all', ...SUITES]) files.set(`api/suites/${name}.xml`, suiteXml(name, f.threads, { group: name === 'all' ? null : name }));
  return files;
}
