import ts from 'typescript';
import { normalise } from '../automation/locators.js';

export interface SourceFile { path: string; content: string }
export interface Problem { path: string; line: number; message: string }
interface PageClass { name: string; base: string; path: string; route: string | null; methods: { name: string; parameters: string }[] }
interface LocatorEntry { path: string; group: string; name: string; parameters: number; locator: string }
/** What a project already has, so that it is used again and not written twice. */
export interface Inventory {
  pages: PageClass[]; locators: LocatorEntry[]; keywords: { path: string; name: string }[]; steps: { path: string; sentence: string }[];
  data: { path: string; fields: string[] }[]; paths: Set<string>;
}
type Role = 'test' | 'page' | 'locators' | 'keywords' | 'steps' | 'fixtures' | 'data' | 'feature' | 'framework' | 'other';

export function roleOf(path: string): Role {
  if (path.startsWith('framework/')) return 'framework';
  if (path.endsWith('.spec.ts')) return 'test';
  if (path.endsWith('.feature')) return 'feature';
  if (/\.(json|csv)$/.test(path)) return 'data';
  const folder = path.split('/')[0]!;
  return ({ pages: 'page', components: 'page', locators: 'locators', keywords: 'keywords', steps: 'steps', fixtures: 'fixtures' } as Record<string, Role>)[folder] ?? 'other';
}

const parse = (f: SourceFile): ts.SourceFile => ts.createSourceFile(f.path, f.content, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
const each = (node: ts.Node, visit: (n: ts.Node) => void): void => { visit(node); node.forEachChild((c) => each(c, visit)); };
const nameOf = (n: ts.PropertyName | undefined): string => n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : '';
const classes = (source: ts.SourceFile): ts.ClassDeclaration[] => source.statements.filter((s) => ts.isClassDeclaration(s));
const baseOf = (c: ts.ClassDeclaration): string => c.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression.getText() ?? '';

function pageClass(path: string, c: ts.ClassDeclaration): PageClass {
  const route = c.members.find((m): m is ts.PropertyDeclaration => ts.isPropertyDeclaration(m) && nameOf(m.name) === 'path')?.initializer;
  const open = (m: ts.ClassElement) => !(ts.canHaveModifiers(m) && ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword));
  return {
    name: c.name?.text ?? '', base: baseOf(c), path, route: route && ts.isStringLiteralLike(route) ? route.text : null,
    methods: c.members.flatMap((m) => open(m) && ts.isMethodDeclaration(m) ? [{ name: nameOf(m.name), parameters: m.parameters.map((p) => p.getText()).join(', ') }]
      : open(m) && ts.isPropertyDeclaration(m) && nameOf(m.name) !== 'path' ? [{ name: nameOf(m.name), parameters: '' }] : []),
  };
}

/** The entries of `export const name = call({ key: ... })`. */
function entries(source: ts.SourceFile, call: string): { group: string; key: string; value: ts.Node }[] {
  const found: { group: string; key: string; value: ts.Node }[] = [];
  each(source, (n) => {
    if (!ts.isCallExpression(n) || n.expression.getText() !== call || !n.arguments[0] || !ts.isObjectLiteralExpression(n.arguments[0])) return;
    const group = ts.isVariableDeclaration(n.parent) ? n.parent.name.getText() : '';
    for (const p of n.arguments[0].properties) found.push({ group, key: nameOf(p.name), value: ts.isPropertyAssignment(p) ? p.initializer : p });
  });
  return found;
}

const bodyOf = (value: ts.Node): { locator: string; parameters: number } => {
  if (!ts.isArrowFunction(value)) return { locator: normalise(value.getText()), parameters: 0 };
  const scope = value.parameters[0]?.name.getText() ?? '';
  const text = value.body.getText();
  return { locator: normalise(scope && text.startsWith(`${scope}.`) ? text.slice(scope.length + 1) : text), parameters: Math.max(0, value.parameters.length - 1) };
};

export function inventory(files: SourceFile[]): Inventory {
  const all: Inventory = { pages: [], locators: [], keywords: [], steps: [], data: [], paths: new Set(files.map((f) => f.path.toLowerCase())) };
  for (const f of files) {
    const role = roleOf(f.path);
    if (role === 'page') for (const c of classes(parse(f))) all.pages.push(pageClass(f.path, c));
    else if (role === 'locators') for (const e of entries(parse(f), 'locators')) all.locators.push({ path: f.path, group: e.group, name: e.key, ...bodyOf(e.value) });
    else if (role === 'keywords') for (const e of entries(parse(f), 'keywords')) all.keywords.push({ path: f.path, name: e.key });
    else if (role === 'steps') for (const e of entries(parse(f), 'steps')) all.steps.push({ path: f.path, sentence: e.key });
    else if (role === 'data') all.data.push({ path: f.path, fields: fieldsOf(f) });
  }
  return all;
}
function fieldsOf(f: SourceFile): string[] {
  if (f.path.endsWith('.csv')) return (f.content.split(/\r?\n/)[0] ?? '').split(',').map((c) => c.trim().replace(/^"|"$/g, '')).filter(Boolean).slice(0, 30);
  try {
    const value = JSON.parse(f.content) as unknown;
    const one = Array.isArray(value) ? value[0] : value;
    return one && typeof one === 'object' ? Object.keys(one).slice(0, 30) : [];
  } catch { return []; }
}

const PAGE_ACTIONS = ['goto', 'click', 'dblclick', 'fill', 'type', 'press', 'check', 'uncheck', 'selectOption', 'hover', 'tap', 'setInputFiles', 'dragAndDrop', 'evaluate', 'waitForSelector'];
const LOCATOR = /^(getBy(Role|Text|Label|Placeholder|AltText|Title|TestId)|locator|frameLocator)$/;

/** Where a file leaves the conventions of the framework. `others` are the remaining files of the project. */
export function conventionProblems(file: SourceFile, others: Inventory): Problem[] {
  const role = roleOf(file.path);
  if (role === 'framework' || role === 'feature') return [];
  const problems: Problem[] = [];
  if (role === 'data') {
    if (file.path.endsWith('.json')) try { JSON.parse(file.content); } catch (e) { problems.push({ path: file.path, line: 1, message: `This is not valid JSON: ${(e as Error).message}` }); }
    return problems;
  }
  const source = parse(file);
  const add = (node: ts.Node, message: string): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    if (!problems.some((p) => p.line === line && p.message === message)) problems.push({ path: file.path, line, message });
  };
  const usesApp = ['test', 'steps', 'keywords'].includes(role);
  /** Variables that hold a page object, and its class if it is known. */
  const objects = new Map<string, string>();
  const objectClass = (n: ts.Expression): string | undefined => {
    if (ts.isAwaitExpression(n) || ts.isParenthesizedExpression(n)) return objectClass(n.expression);
    if (ts.isCallExpression(n) && n.expression.getText() === 'on') return n.arguments[0]?.getText();
    // on(HomePage).open() gives the page itself.
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'open') return objectClass(n.expression.expression);
    if (ts.isNewExpression(n) && others.pages.some((p) => p.name === n.expression.getText())) return n.expression.getText();
    return ts.isIdentifier(n) ? objects.get(n.text) : undefined;
  };

  each(source, (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const from = n.moduleSpecifier.text;
      if (from === '@playwright/test' && !n.importClause?.isTypeOnly && ['test', 'steps', 'keywords', 'fixtures'].includes(role)) add(n, role === 'fixtures' ? 'Extend the test of ../framework/test.' : 'Import test and expect from fixtures/test, so that shared fixtures and hooks are used.');
      if (/^(node:|fs$|path$|child_process$)/.test(from)) add(n, 'Read files with csv() and json() of framework/data.');
      if (from.startsWith('.')) {
        const parts = [...file.path.split('/').slice(0, -1), ...from.split('/')].reduce<string[]>((all, p) => p === '.' ? all : p === '..' ? all.slice(0, -1) : [...all, p], []).join('/').toLowerCase();
        if (!['', '.ts', '/index.ts'].some((end) => others.paths.has(parts + end))) add(n, `The file ${from} does not exist.`);
      }
      return;
    }
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name)) { const c = objectClass(n.initializer); if (c) objects.set(n.name.text, c); }
    if (ts.isStringLiteralLike(n) && /^https?:\/\//i.test(n.text)) add(n, 'Do not write addresses into scripts. Use a path, or a setting of config/environments.json.');
    if (ts.isPropertyAccessExpression(n) && n.expression.getText() === 'process') add(n, 'Use environment of framework/environment instead of process.');
    if (!ts.isCallExpression(n)) return;
    if (n.expression.kind === ts.SyntaxKind.ImportKeyword || ['require', 'eval'].includes(n.expression.getText())) add(n, 'Do not load code while the test runs.');
    if (!ts.isPropertyAccessExpression(n.expression)) return;
    const method = n.expression.name.text;
    const owner = n.expression.expression;
    if (method === 'waitForTimeout') add(n, 'Do not wait a fixed time. Check for what should appear.');
    if (LOCATOR.test(method) && role !== 'locators') add(n, 'Write locators only in the folder locators.');
    if (usesApp && owner.getText() === 'page' && PAGE_ACTIONS.includes(method)) add(n, `Use a page object or the shared actions instead of page.${method}().`);
    if (owner.getText() === 'test' && ['only'].includes(method)) add(n, 'test.only leaves out all other tests.');
    if (!usesApp) return;
    const known = objectClass(owner);
    if (known) {
      const page = others.pages.find((p) => p.name === known);
      if (page && !['open', 'isOpen', 'page'].includes(method) && !methodsOf(page, others.pages).includes(method)) add(n, `${known} has no method ${method}. It has: ${['open', 'isOpen', ...methodsOf(page, others.pages)].join(', ')}.`);
    }
    if (known || ['actions', 'api', 'pageApi'].includes(owner.getText())) for (const a of n.arguments) for (const l of literals(a)) add(l, `Test data belongs into the folder data, not into the script: ${l.getText().slice(0, 60)}`);
  });

  if (role === 'page') for (const c of classes(source)) {
    const mine = pageClass(file.path, c);
    if (!['BasePage', 'BaseComponent'].includes(baseOf(c)) && !others.pages.some((p) => p.name === baseOf(c))) add(c, `${mine.name} must extend BasePage, or BaseComponent for a shared part.`);
    const same = others.pages.find((p) => p.path !== file.path && (p.name === mine.name || (mine.route !== null && p.route === mine.route)));
    if (same) add(c, `There is already ${same.name} in ${same.path}${same.route ? ` for ${same.route}` : ''}. Use it, or add to it.`);
  }
  if (role === 'locators') for (const e of entries(source, 'locators')) {
    const { locator } = bodyOf(e.value);
    const same = others.locators.find((l) => l.path !== file.path && l.locator === locator);
    if (same) add(e.value, `The same locator is already ${same.group}.${same.name} in ${same.path}.`);
  }
  return problems;
}

/** The methods of a page object, with those of the page object it extends. */
function methodsOf(page: PageClass, all: PageClass[], depth = 0): string[] {
  const base = depth < 5 ? all.find((p) => p.name === page.base) : undefined;
  return [...page.methods.map((m) => m.name), ...(base ? methodsOf(base, all, depth + 1) : [])];
}

const APPROACH: Record<string, string> = {
  page_objects: 'Page objects. Tests are written in TypeScript with page objects.', data_driven: 'Data-driven. Tests use page objects and take their values from files in the folder data, one test for each row.',
  keyword_driven: 'Keyword-driven. Tests are rows of a CSV file in the folder keywords (columns test,keyword,target,value). A test file runs it with keywordTests(test, path, library).',
  hybrid: 'Hybrid. Page objects, data files and keyword files can be combined. Use what fits the test best.',
};
/** The framework in words, for the AI. */
export function describe(f: { approach: string; bdd: boolean }, all: Inventory): string {
  const part = (title: string, lines: string[]) => lines.length ? [title, ...lines.slice(0, 40).map((l) => `  ${l.slice(0, 400)}`)] : [];
  return [
    `Approach: ${APPROACH[f.approach]}${f.bdd ? ' Feature files in the folder features are possible too: featureTests(test, path, ...steps) runs one.' : ' There are no feature files.'}`,
    ...part('Page objects:', all.pages.map((p) => `${p.name} in ${p.path}${p.route ? `, path ${p.route}` : ''}: ${p.methods.map((m) => `${m.name}(${m.parameters})`).join(', ') || 'open() only'}`)),
    ...part('Locators:', Object.entries(Object.groupBy(all.locators, (l) => `${l.group} in ${l.path}`)).map(([group, l]) => `${group}: ${l!.map((x) => `${x.name} = ${x.locator}`).join('; ')}`)),
    ...part('Data files:', all.data.map((d) => `${d.path}: ${d.fields.join(', ')}`)),
    ...part('Keywords of the project:', all.keywords.map((k) => k.name)), ...part('Steps:', all.steps.map((s) => `${s.sentence} (${s.path})`)),
  ].join('\n');
}

/** Fixed texts inside an argument. Paths and names such as {{username}} are allowed. */
function literals(n: ts.Node): ts.StringLiteralLike[] {
  if (ts.isStringLiteralLike(n)) return n.text && !n.text.startsWith('/') && !/^\{\{\s*[\w.-]+\s*\}\}$/.test(n.text) ? [n] : [];
  if (ts.isObjectLiteralExpression(n)) return n.properties.flatMap((p) => ts.isPropertyAssignment(p) ? literals(p.initializer) : []);
  return ts.isArrayLiteralExpression(n) ? n.elements.flatMap(literals) : [];
}

/** Checks new or changed files as if they were already part of the project. */
export function problemsOfChange(changed: SourceFile[], project: SourceFile[]): Problem[] {
  const paths = new Set(changed.map((f) => f.path.toLowerCase()));
  const all = inventory([...project.filter((f) => !paths.has(f.path.toLowerCase())), ...changed]);
  return changed.flatMap((f) => conventionProblems(f, all));
}
