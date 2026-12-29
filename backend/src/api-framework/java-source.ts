/** Reads what the server needs to know of Java files. The compiler of the worker has the last word. */
export interface JavaTest { method: string; title: string; groups: string[]; dependsOn: string[]; line: number; body: string }
export interface EndpointUse { method: string; path: string; line: number }
export interface JavaFile { package: string; className: string; base: string; tests: JavaTest[]; endpoints: EndpointUse[]; literals: { text: string; line: number }[]; code: string }

/** The same text with comments blanked, and once more with the contents of strings blanked as well. Positions stay. */
export function masks(source: string): { code: string; bare: string; literals: { text: string; at: number }[] } {
  let code = '', bare = '';
  const literals: { text: string; at: number }[] = [];
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  for (const m of source.matchAll(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"""[\s\S]*?(?:(?<!\\)"""|$)|"(?:[^"\\\n]|\\.)*(?:"|$|(?=\n))|'(?:[^'\\\n]|\\.)*'|[^"'/]+|[\s\S]/g)) {
    const t = m[0];
    if (t.startsWith('/*') || t.startsWith('//')) { code += blank(t); bare += blank(t); } else if (t[0] === '"' && t.length > 1) {
      literals.push({ text: t.startsWith('"""') ? t.slice(3, -3) : t.slice(1, -1), at: m.index });
      code += t; bare += `"${blank(t.slice(1, -1))}"`;
    } else if (t[0] === "'" && t.length > 1) { code += t; bare += `'${blank(t.slice(1, -1))}'`; } else { code += t; bare += t; }
  }
  return { code, bare, literals };
}
const PAIR: Record<string, string> = { '(': ')', '{': '}' };
function closing(bare: string, open: number): number {
  const [a, b] = [bare[open]!, PAIR[bare[open]!]!];
  for (let i = open, depth = 0; i < bare.length; i++) if (bare[i] === a) depth++; else if (bare[i] === b && --depth === 0) return i;
  return bare.length;
}
const unescape = (text: string): string => { try { return JSON.parse(`"${text.replace(/\\'/g, "'")}"`) as string; } catch { return text; } };
const list = (args: string, name: string): string[] => { const m = new RegExp(`\\b${name}\\s*=\\s*(\\{[^}]*\\}|"(?:[^"\\\\]|\\\\.)*")`).exec(args); return m ? [...m[1]!.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => unescape(x[1]!)) : []; };

export function readJava(source: string): JavaFile {
  const { code, bare, literals } = masks(source);
  const lineAt = (at: number) => source.slice(0, at).split('\n').length;
  const tests: JavaTest[] = [];
  for (const m of bare.matchAll(/@Test\b/g)) {
    let at = m.index + m[0].length;
    let args = '';
    const next = /^\s*\(/.exec(bare.slice(at));
    if (next) { const open = at + next[0].length - 1, end = closing(bare, open); args = code.slice(open + 1, end); at = end + 1; }
    const signature = /^(?:\s*@\w+(?:\s*\([^)]*\))?)*\s*((?:[\w<>\[\],.?]+\s+)+)(\w+)\s*\(/.exec(bare.slice(at));
    if (!signature || /\bclass\b/.test(signature[1]!)) continue;
    const parameters = closing(bare, at + signature[0].length - 1);
    const open = bare.indexOf('{', parameters);
    if (/\benabled\s*=\s*false\b/.test(args)) continue;
    const description = /\bdescription\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(args)?.[1];
    tests.push({ method: signature[2]!, title: (description && unescape(description).trim()) || signature[2]!, groups: list(args, 'groups'), dependsOn: list(args, 'dependsOnMethods'), line: lineAt(m.index), body: open < 0 ? '' : bare.slice(open, closing(bare, open) + 1) });
  }
  const endpoints: EndpointUse[] = [];
  for (const m of code.matchAll(/\bEndpoint\s*\.\s*(get|post|put|patch|delete)\s*\(\s*"([^"\s]+)"/g)) endpoints.push({ method: m[1]!.toUpperCase(), path: m[2]!, line: lineAt(m.index) });
  for (const m of code.matchAll(/\bEndpoint\s*\.\s*of\s*\(\s*"([A-Z]+) (\/[^"\s]*)"/g)) endpoints.push({ method: m[1]!, path: m[2]!, line: lineAt(m.index) });
  const type = /\b(?:class|record|interface|enum)\s+(\w+)(?:[^{]*?\bextends\s+(\w+))?/.exec(bare);
  return { package: /^\s*package\s+([\w.]+)\s*;/m.exec(bare)?.[1] ?? '', className: type?.[1] ?? '', base: type?.[2] ?? '', tests, endpoints, literals: literals.map((l) => ({ text: l.text, line: lineAt(l.at) })), code: bare };
}
