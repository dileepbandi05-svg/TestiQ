/** Matches every locator Playwright users write: page.getByRole(...), page.locator(...).first() and so on. */
const START = /(?:getBy(?:Role|Text|Label|Placeholder|AltText|Title|TestId)|locator|frameLocator)\s*\(/g;
const CHAIN = /^\s*\.\s*(?:getBy(?:Role|Text|Label|Placeholder|AltText|Title|TestId)|locator|filter|first|last|nth|and|or)\s*\(/;

/** The index after the bracket that closes the one opened just before `from`, or -1. Skips strings. */
function closing(code: string, from: number): number {
  let depth = 1;
  let quote = '';
  for (let i = from; i < code.length; i++) {
    const c = code[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

export interface FoundLocator { start: number; end: number; text: string }

export function findLocators(code: string): FoundLocator[] {
  const found: FoundLocator[] = [];
  START.lastIndex = 0;
  for (let m = START.exec(code); m; m = START.exec(code)) {
    let end = closing(code, m.index + m[0].length);
    if (end < 0) continue;
    for (let next = CHAIN.exec(code.slice(end)); next; next = CHAIN.exec(code.slice(end))) {
      const after = closing(code, end + next[0].length);
      if (after < 0) break;
      end = after;
    }
    found.push({ start: m.index, end, text: code.slice(m.index, end) });
    START.lastIndex = end;
  }
  return found;
}

/** Playwright reports locators in its own formatting, so quotes and spaces outside names must not matter. */
export function normalise(locator: string): string {
  return locator.replace(/(["'`])((?:\\.|(?!\1).)*)\1|\s+/g, (_, quote: string | undefined, text: string | undefined) =>
    quote ? JSON.stringify((text ?? '').replace(/\\(["'`])/g, '$1')) : '').replace(/,([}\)])/g, '$1');
}

/** Finds the reported locator in a script: on the reported line, or anywhere if there is exactly one. */
export function locate(code: string, line: number, reported: string): (FoundLocator & { line: number; inAssertion: boolean }) | undefined {
  const wanted = normalise(reported);
  const matches = findLocators(code).filter((l) => normalise(l.text) === wanted)
    .map((l) => ({ ...l, line: code.slice(0, l.start).split('\n').length, inAssertion: /\bexpect(?:\.soft)?\s*\([^;]*$/.test(code.slice(0, l.start).split(';').pop()!) }));
  return matches.find((m) => m.line === line) ?? (matches.length === 1 ? matches[0] : undefined);
}
