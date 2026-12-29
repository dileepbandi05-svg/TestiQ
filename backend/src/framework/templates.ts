import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const APPROACHES = ['plain', 'page_objects', 'data_driven', 'keyword_driven', 'hybrid'];
export interface Framework { approach: string; bdd: boolean; reports: string[] }
export const NO_FRAMEWORK: Framework = { approach: 'plain', bdd: false, reports: [] };

const ROOT = join(import.meta.dirname, '..', '..', '..', 'framework');
const part = (name: string): Map<string, string> => new Map(readdirSync(join(ROOT, name), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
  const file = join(e.parentPath, e.name);
  return [relative(join(ROOT, name), file).split(sep).join('/'), readFileSync(file, 'utf8').replaceAll('\r\n', '\n')] as const;
}).sort());

/** Files below framework/ belong to TestiQ and are kept up to date. The others are examples that the project changes as it likes. */
export const isManaged = (path: string): boolean => path.startsWith('framework/');

/** What a project with these choices starts with. */
export function templateFiles(f: Framework): Map<string, string> {
  if (f.approach === 'plain') return new Map();
  const wanted = ['core', ...(['data_driven', 'hybrid'].includes(f.approach) ? ['data_driven'] : []), ...(['keyword_driven', 'hybrid'].includes(f.approach) ? ['keyword_driven'] : []), ...(f.bdd ? ['bdd'] : [])];
  return new Map(wanted.flatMap((name) => [...part(name)]));
}

/** Packages the test project needs on a tester's own computer. The versions are those of the browser worker. */
export function dependencies(f: Framework): Record<string, string> {
  return {
    ...(f.bdd && { '@cucumber/cucumber-expressions': '20.2.0', '@cucumber/gherkin': '43.1.2', '@cucumber/messages': '35.0.0' }),
    ...(f.reports.includes('allure') && { allure: '3.34.1', 'allure-playwright': '3.16.0' }),
  };
}
