import { CucumberExpression, ParameterTypeRegistry, RegularExpression } from '@cucumber/cucumber-expressions';
import { AstBuilder, compile, GherkinClassicTokenMatcher, Parser } from '@cucumber/gherkin';
import { IdGenerator, type Pickle } from '@cucumber/messages';
import { readFileSync } from 'node:fs';
import type { test as frameworkTest, World } from './test';

/** Values from the sentence come first, then a table (rows of cells) or a longer text. */
export type StepAction = (world: World, ...values: any[]) => Promise<void>;
const types = new ParameterTypeRegistry();

/** Declares steps by their sentence, for example 'the title is {string}'. A sentence that begins with ^ is a regular expression. */
export const steps = <T extends Record<string, StepAction>>(all: T): T => all;

/** Makes a test of every scenario in a feature file. Playwright runs it, so browsers, retries, evidence and reports are the same as for other tests. */
export function featureTests(test: typeof frameworkTest, path: string, ...libraries: Record<string, StepAction>[]): void {
  const known = libraries.flatMap((l) => Object.entries(l)).map(([sentence, act]) => ({ sentence, act, expression: sentence.startsWith('^') ? new RegularExpression(new RegExp(sentence), types) : new CucumberExpression(sentence, types) }));
  const newId = IdGenerator.uuid();
  const document = new Parser(new AstBuilder(newId), new GherkinClassicTokenMatcher()).parse(readFileSync(path, 'utf8'));
  const seen = new Map<string, number>();

  test.describe(document.feature?.name ?? path, () => {
    for (const pickle of compile(document, path, newId)) {
      const ready = pickle.steps.map((step) => ({ step, run: prepare(step) }));
      const tags = pickle.tags.map((t) => t.name);
      // Scenarios of an outline share a name.
      const times = (seen.get(pickle.name) ?? 0) + 1;
      seen.set(pickle.name, times);
      const cases = tags.filter((t) => /^@TC-\d+$/i.test(t)).map((t) => ` [${t.slice(1).toUpperCase()}]`).join('');
      test(`${pickle.name}${times > 1 ? ` (${times})` : ''}${cases}`, { tag: tags }, async ({ page, on, actions, api, pageApi }) => {
        for (const { step, run } of ready) await test.step(step.text, () => run({ page, on, actions, api, pageApi }));
      });
    }
  });

  function prepare(step: Pickle['steps'][number]): (world: World) => Promise<void> {
    const matches = known.flatMap((k) => { const values = k.expression.match(step.text); return values ? [{ ...k, values }] : []; });
    if (!matches.length) throw new Error(`${path}: no step fits "${step.text}". Add it to the folder steps.`);
    if (matches.length > 1) throw new Error(`${path}: several steps fit "${step.text}": ${matches.map((m) => `"${m.sentence}"`).join(', ')}.`);
    const { act, values } = matches[0]!;
    const table = step.argument?.dataTable?.rows.map((r) => r.cells.map((c) => c.value));
    const extra = table ?? step.argument?.docString?.content;
    return (world) => act(world, ...values.map((v) => v.getValue(null)), ...(extra === undefined ? [] : [extra]));
  }
}
