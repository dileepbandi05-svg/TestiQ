import type { Locator } from '@playwright/test';
import { csv, json } from './data';
import type { Find } from './locators';
import type { test as frameworkTest, World } from './test';

export type Keyword = (world: World, target: string, value: string) => Promise<void>;
export interface Library {
  /** The project's own keywords, by name. */
  keywords?: Record<string, Keyword>;
  /** The locators a file can name, for example { home: homeLocators } for the target home.content. */
  locators: Record<string, Record<string, Find>>;
}
interface Step { keyword: string; target?: string; value?: string }
interface KeywordTest { test: string; steps: Step[] }

/** Keywords for steps that several tests need. */
export const keywords = <T extends Record<string, Keyword>>(all: T): T => all;

const onElement = (act: (world: World, element: Locator, value: string) => Promise<void>) => act;
const ELEMENT = {
  click: onElement(({ actions }, e) => actions.click(e)), type: onElement(({ actions }, e, v) => actions.type(e, v)), clear: onElement(({ actions }, e) => actions.clear(e)),
  choose: onElement(({ actions }, e, v) => actions.choose(e, v)), check: onElement(({ actions }, e) => actions.check(e)), uncheck: onElement(({ actions }, e) => actions.check(e, false)),
  press: onElement(({ actions }, e, v) => actions.press(e, v)), see: onElement(({ actions }, e) => actions.see(e)), 'not see': onElement(({ actions }, e) => actions.notSee(e)),
  'text is': onElement(({ actions }, e, v) => actions.textIs(e, v)), contains: onElement(({ actions }, e, v) => actions.contains(e, v)), 'value is': onElement(({ actions }, e, v) => actions.valueIs(e, v)),
  count: onElement(({ actions }, e, v) => actions.count(e, Number(v))),
};
const PAGE: Record<string, Keyword> = { open: ({ actions }, target) => actions.open(target), at: ({ actions }, target) => actions.at(target) };

const plain = (name: string) => name.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

/**
 * Makes a test of every test in a CSV file (columns test, keyword, target, value) or a JSON file ([{ "test", "steps": [...] }]).
 * In a CSV file, rows without a test name belong to the test above. Mistakes in the file are reported before anything runs.
 */
export function keywordTests(test: typeof frameworkTest, path: string, library: Library): void {
  const own = new Map(Object.entries(library.keywords ?? {}).map(([name, keyword]) => [plain(name), keyword]));
  for (const { test: title, steps } of read(path)) {
    const ready = steps.map((step, i) => ({ step, run: prepare(step, `${path}, test "${title}", step ${i + 1}`) }));
    test(title, async ({ page, on, actions, api, pageApi }) => {
      for (const { step, run } of ready) await test.step([step.keyword, step.target, step.value].filter(Boolean).join(' '), () => run({ page, on, actions, api, pageApi }));
    });
  }

  function prepare(step: Step, place: string): (world: World) => Promise<void> {
    const name = plain(step.keyword);
    const target = step.target ?? '', value = step.value ?? '';
    const keyword = own.get(name) ?? PAGE[name];
    if (keyword) return (world) => keyword(world, target, value);
    const act = ELEMENT[name as keyof typeof ELEMENT];
    if (!act) throw new Error(`${place}: the keyword "${step.keyword}" does not exist. There are: ${[...own.keys(), ...Object.keys(PAGE), ...Object.keys(ELEMENT)].join(', ')}.`);
    // home.row(Asha) passes Asha to the locator.
    const [, group = '', element = '', values] = /^(\w+)\.(\w+)(?:\((.*)\))?$/.exec(target) ?? [];
    const find = library.locators[group]?.[element];
    if (!find) throw new Error(`${place}: there is no locator "${target}".`);
    return (world) => act(world, find(world.page, ...(values ? values.split(',').map((v) => v.trim()) : [])), value);
  }
}

function read(path: string): KeywordTest[] {
  if (path.endsWith('.json')) return json<KeywordTest[]>(path);
  const tests: KeywordTest[] = [];
  for (const [i, row] of csv(path).entries()) {
    if (row['test']) tests.push({ test: row['test'], steps: [] });
    if (!tests.length) throw new Error(`${path}: row ${i + 2} has no test name.`);
    tests.at(-1)!.steps.push({ keyword: row['keyword'] ?? '', target: row['target'], value: row['value'] });
  }
  return tests;
}
