import { readFileSync } from 'node:fs';
import { environment } from './environment';

export type Row = Record<string, string>;
let counter = 0;

/** Test data from a JSON file, for example json('data/members.json'). */
export function json<T = unknown>(path: string): T {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch (e) { throw new Error(`${path}: ${(e as Error).message}`); }
}

/** Test data from a CSV file. The first line names the columns. */
export function csv(path: string): Row[] {
  const [names, ...lines] = parseCsv(readFileSync(path, 'utf8'));
  if (!names) throw new Error(`${path} is empty.`);
  if (new Set(names).size !== names.length) throw new Error(`${path}: two columns have the same name.`);
  return lines.map((cells, i) => {
    if (cells.length !== names.length) throw new Error(`${path}: row ${i + 2} has ${cells.length} values, but there are ${names.length} columns.`);
    return Object.fromEntries(names.map((name, n) => [name, cells[n]!]));
  });
}

/** Rows of a CSV text. Values in double quotes may contain commas, quotes ("") and line breaks. Empty lines are left out. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '', quoted = false, wasQuoted = false;
  const endCell = () => { rows.at(-1)!.push(wasQuoted ? cell : cell.trim()); cell = ''; wasQuoted = false; };
  const source = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (source[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cell.trim()) { quoted = wasQuoted = true; cell = ''; }
    else if (c === ',') endCell();
    else if (c === '\n') { endCell(); rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  endCell();
  return rows.filter((row) => row.some((value) => value !== ''));
}

/**
 * Puts values in place of {{username}}, {{password}}, {{unique}} and {{name of a setting}}.
 * The actions do this themselves, so data files and test names never hold a real password.
 */
export function resolve(value: string): string {
  return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key: string) => {
    if (key === 'username' || key === 'password') {
      if (!environment[key]) throw new Error(`The environment "${environment.name}" has no ${key}.`);
      return environment[key];
    }
    if (key === 'unique') return `${Date.now().toString(36)}${(counter++).toString(36)}`;
    return String(environment.setting(key));
  });
}
