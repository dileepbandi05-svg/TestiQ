import { randomUUID } from 'node:crypto';
import type { Job } from '../api.js';

/** The values that a test can use as {{name}}: the test account, the environment's secrets, and what earlier tests kept. */
export class Variables {
  private readonly values: Map<string, string>;

  constructor(job: Pick<Job, 'environment' | 'secrets'>) {
    this.values = new Map(Object.entries(job.secrets ?? {}));
    if (job.environment.username) this.values.set('username', job.environment.username);
    if (job.environment.password) this.values.set('password', job.environment.password);
  }
  set(name: string, value: string): void { this.values.set(name, value); }

  get(name: string): string {
    if (name === 'uuid') return randomUUID();
    if (name === 'timestamp') return String(Date.now());
    const value = this.values.get(name);
    if (value === undefined) throw new Error(`{{${name}}} has no value. Add it to the environment, or keep it in a test that runs earlier.`);
    return value;
  }
  /** Replaces every {{name}}. `encode` makes a value safe for the place it goes to. */
  fill(text: string, encode: (value: string) => string = (v) => v): string {
    return text.replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (_, name: string) => encode(this.get(name)));
  }
}

/**
 * Turns {{name}} in a query into parameters, so that a value can never become part of the statement.
 * `placeholder` gives the n-th one, counted from 1.
 */
export function bind(sql: string, variables: Variables, placeholder: (n: number) => string): { text: string; values: string[] } {
  const values: string[] = [];
  // Quoted text and comments are taken as a whole, everything else one variable at a time.
  const text = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (part, name?: string) => {
    if (name) { values.push(variables.get(name)); return placeholder(values.length); }
    const inside = /^['"`]/.test(part) && /\{\{\s*([A-Za-z_]\w*)\s*\}\}/.exec(part)?.[1];
    if (inside) throw new Error(`Write {{${inside}}} without quotes. Its value is passed to the database separately.`);
    return part;
  });
  return { text, values };
}
