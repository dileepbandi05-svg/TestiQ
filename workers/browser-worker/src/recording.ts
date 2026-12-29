/** One recorded step: the code, and the words for a test case. */
export interface Step { code: string; name: string; text?: string; expected?: string }

export const literal = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

/** Describes generated code in words, e.g. `Click button "Save"`. */
export function describe(name: string, code: string): string {
  const role = /getByRole\('([a-z]+)'(?:, \{ name: '((?:\\.|[^'\\])*)')?/.exec(code);
  const other = /getBy(Label|Placeholder|Text|Title|AltText|TestId)\('((?:\\.|[^'\\])*)'/.exec(code);
  const target = role ? `${role[1]}${role[2] ? ` "${role[2]}"` : ''}` : other ? `${{ Label: 'field', Placeholder: 'field' }[other[1]!] ?? 'element'} "${other[2]}"` : 'the element';
  const value = /\.(?:fill|press|selectOption|goto|toContainText|toHaveValue)\((?:'((?:\\.|[^'\\])*)'|process\.env\.(\w+))/.exec(code);
  const given = value?.[2] ? { QORVEX_PASSWORD: 'the test account password', QORVEX_USERNAME: 'the test account user name' }[value[2]] ?? value[2] : `"${value?.[1] ?? ''}"`;
  switch (name) {
    case 'navigate': return `Open ${value?.[1] ?? 'the page'}`;
    case 'click': return `Click ${target}`;
    case 'fill': return `Enter ${given} in ${target}`;
    case 'press': return `Press ${value?.[1] ?? 'a key'} in ${target}`;
    case 'select': return `Choose ${given} in ${target}`;
    case 'check': return `Tick ${target}`;
    case 'uncheck': return `Clear ${target}`;
    case 'setInputFiles': return `Choose a file in ${target}`;
    case 'assertVisible': return `${target} is visible`;
    case 'assertText': return `${target} contains ${given}`;
    case 'assertValue': return `${target} has the value ${given}`;
    default: return code;
  }
}

/** Replaces what must not be in a script: passwords always, the user name and address so the script runs in every environment. */
export function portable(code: string, env: { baseUrl: string; username: string | null; password: string | null }, isPassword: boolean): string {
  if (isPassword) code = code.replace(/\.fill\('(?:\\.|[^'\\])*'\)/, '.fill(process.env.QORVEX_PASSWORD!)');
  if (env.password) code = code.replaceAll(literal(env.password), 'process.env.QORVEX_PASSWORD!');
  if (env.username) code = code.replaceAll(literal(env.username), 'process.env.QORVEX_USERNAME!');
  const origin = new URL(env.baseUrl).origin;
  return code.replaceAll(`'${origin}/`, `'/`).replaceAll(`'${origin}'`, `'/'`);
}

export function script(steps: Step[]): string {
  const body = steps.flatMap((s) => s.code.split('\n')).map((line) => (line ? `  ${line}` : '')).join('\n');
  return `import { expect, test } from '@playwright/test';\n\ntest('recorded test', async ({ page }) => {\n${body}\n});\n`;
}

/** Test case steps: an assertion becomes the expected result of the action before it. */
export function testSteps(steps: Step[]): { text: string; expected: string }[] {
  const out: { text: string; expected: string }[] = [];
  for (const s of steps) {
    const words = describe(s.name, s.code);
    if (!s.name.startsWith('assert')) out.push({ text: words, expected: '' });
    else if (out.length) out.at(-1)!.expected += `${out.at(-1)!.expected ? '\n' : ''}${words}`;
    else out.push({ text: 'Open the page', expected: words });
  }
  return out;
}

