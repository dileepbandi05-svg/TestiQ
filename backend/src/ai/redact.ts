const PATTERNS: RegExp[] = [
  // Each matches some context in group 1 and the secret in group 2.
  /(\bbearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
  /(\/\/[^\s/:@'"`]+:)([^\s/@'"`]+)(?=@)/g,
  /((?:pass(?:word|wd)?|pwd|secret|token|api[-_ ]?key|pin)[^\n]{0,60}?\.(?:fill|type|pressSequentially)\(\s*['"`])([^'"`\n]+)/gi,
  /(\b[\w-]*(?:password|passwd|pwd|secret|token|api[-_]?key)["']?\s*[:=]\s*["'`]?)([^\s"'`,;)}\]]{3,})/gi,
  /(\b)(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*)/g,
  /(-----BEGIN [A-Z ]*PRIVATE KEY-----)([\s\S]+?)(?=-----END)/g,
];
const HIDDEN = /^(?:HIDDEN_\d+|process\.|env\.|string\b|wrong|invalid)/;

/** Takes what looks like a secret out of a text before a model sees it. `restore` puts it back into an answer. */
export class Redactor {
  private readonly secrets: string[] = [];

  hide(text: string): string {
    return PATTERNS.reduce((t, p) => t.replace(p, (all: string, before: string, secret: string) => {
      if (HIDDEN.test(secret)) return all;
      let at = this.secrets.indexOf(secret);
      if (at < 0) at = this.secrets.push(secret) - 1;
      return `${before}HIDDEN_${at + 1}`;
    }), text);
  }
  restore(text: string): string {
    return text.replace(/HIDDEN_(\d+)/g, (all, n: string) => this.secrets[Number(n) - 1] ?? all);
  }
}
/** Hides secrets for good, in every text of a value. */
export function hideSecrets<T>(value: T): T {
  const redactor = new Redactor();
  const walk = (v: unknown): unknown => typeof v === 'string' ? redactor.hide(v)
    : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  return walk(value) as T;
}
