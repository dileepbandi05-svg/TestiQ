import { normalise } from '../automation/locators.js';
import type { Inventory, SourceFile } from './conventions.js';

export interface MappedElement { kind: string; name: string; locator: string; details: Record<string, unknown> }
const words = (text: string): string[] => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[A-Za-z0-9]+/g) ?? [];
const pascal = (text: string): string => words(text).slice(0, 6).map((w) => w[0]!.toUpperCase() + w.slice(1)).join('');
const quote = (text: string): string => `'${text.replace(/[\\']/g, '\\$&').replace(/\n/g, '\\n')}'`;

/** Writes the page object and its locators from what the Application Explorer found. Locators that exist already are used, not repeated. */
export function writePageObject(title: string, route: string, elements: MappedElement[], existing: Inventory): SourceFile[] {
  const name = pascal(title) || 'New';
  const base = `${name[0]!.toLowerCase()}${name.slice(1)}`;
  const file = words(title).join('-').toLowerCase() || 'new';
  const group = `${base}Locators`;
  const lines: string[] = [], methods: string[] = [];
  const imports = new Map<string, string>();
  const keys = new Set<string>(), names = new Set(['open', 'isOpen', 'path', 'page', 'scope', 'find', 'component', 'actions']);
  const unique = (wanted: string, taken: Set<string>): string => { let n = wanted, i = 2; while (taken.has(n)) n = `${wanted}${i++}`; taken.add(n); return n; };

  const seen = new Set<string>();
  for (const e of elements) {
    const label = pascal(e.name === '(no name)' ? '' : e.name) || pascal(e.kind);
    const type = String(e.details['type'] ?? '');
    const tick = ['checkbox', 'radio'].includes(type);
    const method = { input: tick ? `tick${label}` : `enter${label}`, dropdown: `choose${label}`, button: `press${label}`, table: `${label[0]!.toLowerCase()}${label.slice(1)}Contains`, heading: `shows${label}` }[e.kind];
    if (!method || !e.locator || seen.has(normalise(e.locator)) || type === 'submit' && e.kind === 'input') continue;
    seen.add(normalise(e.locator));
    const same = existing.locators.find((l) => l.locator === normalise(e.locator));
    let from = `${same?.group}.${same?.name}`;
    if (same) imports.set(same.path, same.group);
    else {
      const key = unique(`${label[0]!.toLowerCase()}${label.slice(1)}${{ button: 'Button', heading: 'Heading', table: 'Table' }[e.kind] ?? ''}`.replace(/^(\d)/, 'n$1'), keys);
      lines.push(`  ${key}: (page) => page.${e.locator},`);
      from = `${group}.${key}`;
    }
    const element = `this.find(${from})`;
    const [parameters, action] = e.kind === 'input' ? (tick ? ['', `check(${element})`] : ['value: string', `type(${element}, value)`])
      : e.kind === 'dropdown' ? ['option: string', `choose(${element}, option)`] : e.kind === 'button' ? ['', `click(${element})`]
      : e.kind === 'table' ? ['text: string', `contains(${element}, text)`] : ['', `see(${element})`];
    methods.push(`  async ${unique(method, names)}(${parameters}): Promise<void> { await this.actions.${action}; }`);
  }
  if (lines.length) imports.set(`locators/${file}.locators.ts`, group);
  const page = [
    `import { BasePage } from '../framework/base-page';`, ...[...imports].map(([path, what]) => `import { ${what} } from '../${path.replace(/\.ts$/, '')}';`), '',
    `export class ${name}Page extends BasePage {`, `  readonly path = ${quote(route)};`, ...(methods.length ? ['', ...methods] : []), '}', '',
  ].join('\n');
  return [
    ...(lines.length ? [{ path: `locators/${file}.locators.ts`, content: [`import { locators } from '../framework/locators';`, '', `export const ${group} = locators({`, ...lines, '});', ''].join('\n') }] : []),
    { path: `pages/${file}.page.ts`, content: page },
  ];
}
