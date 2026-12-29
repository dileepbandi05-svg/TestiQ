import type { Candidate } from './api.js';

interface Element { role: string; name: string }

/** Reads roles and names from the page snapshot Playwright attaches to a failed test. */
export function snapshotElements(markdown: string): Element[] {
  const found: Element[] = [];
  for (const line of markdown.split('\n')) {
    const m = /^\s*- '?([a-z]+)(?: "((?:\\.|[^"\\])*)")?/.exec(line);
    if (m && m[2]) found.push({ role: m[1]!, name: m[2].replace(/\\(.)/g, '$1') });
  }
  return found;
}

/** The locator an error is waiting for, from Playwright's message and call log. */
export function missingLocator(message: string): string | undefined {
  // "resolved to" means the element exists, so the locator is not what broke.
  if (/locator resolved to|strict mode violation/.test(message)) return undefined;
  return (/waiting for (.+?)(?: to be visible)?$/m.exec(message) ?? /^Locator:\s*(.+)$/m.exec(message))?.[1]?.trim();
}

const words = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Share of letter pairs two texts have in common (Dice), from 0 to 1. */
export function similarity(a: string, b: string): number {
  const pairs = (t: string) => { const s = ` ${words(t).join(' ')} `; return Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)); };
  const left = pairs(a);
  const right = pairs(b);
  if (left.length < 2 || right.length < 2) return 0;
  const rest = [...right];
  const common = left.filter((p) => { const i = rest.indexOf(p); if (i < 0) return false; rest.splice(i, 1); return true; }).length;
  return (2 * common) / (left.length + right.length);
}

const FIELD_ROLES = ['textbox', 'combobox', 'checkbox', 'radio', 'spinbutton', 'searchbox', 'switch', 'slider', 'listbox'];
const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** What the test was looking for: a role if the locator names one, and words that describe the element. */
function target(locator: string): { roles?: string[]; text: string } | undefined {
  const last = locator.slice(Math.max(locator.lastIndexOf('getBy'), locator.lastIndexOf('locator(')));
  const strings = [...last.matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]!);
  if (last.startsWith('getByRole')) return strings[1] ? { roles: [strings[0]!], text: strings[1] } : undefined;
  if (/^getBy(Label|Placeholder)/.test(last)) return { roles: FIELD_ROLES, text: strings[0] ?? '' };
  if (/^getBy/.test(last)) return { text: strings[0] ?? '' };
  // CSS and XPath: ids, classes and attribute values usually describe the element, e.g. #save-member
  const css = strings[0] ?? '';
  const tag = /(?:^|[\s>/])(button|input|select|textarea|a)\b/.exec(css)?.[1];
  const roles = tag === 'button' ? ['button'] : tag === 'a' ? ['link'] : tag ? FIELD_ROLES : undefined;
  return { roles, text: css.replace(/\b(button|input|select|textarea|div|span|btn|id|class|name|type|submit)\b/g, ' ') };
}

/** Proposes locators for elements that are on the page and resemble the one that is missing. */
export function recommend(locator: string, elements: Element[]): Candidate[] {
  const wanted = target(locator);
  if (!wanted || !words(wanted.text).length) return [];
  const seen = new Set<string>();
  return elements
    .filter((e) => (!wanted.roles || wanted.roles.includes(e.role)) && e.role !== 'text' && e.role !== 'generic' && !seen.has(`${e.role}|${e.name}`) && seen.add(`${e.role}|${e.name}`))
    .map((e) => ({ e, score: similarity(wanted.text, e.name), unique: elements.filter((o) => o.role === e.role && o.name === e.name).length === 1 }))
    .filter((c) => c.score >= 0.45 && c.unique)
    .sort((a, b) => b.score - a.score).slice(0, 3)
    .map(({ e, score }) => ({
      locator: `getByRole(${quote(e.role)}, { name: ${quote(e.name)}, exact: true })`, score: Math.round(score * 100) / 100,
      reason: `The page has a ${e.role} named "${e.name}", whose name resembles the one the test looks for.`,
    }));
}
