import { unzipSync, zipSync, type Zippable } from 'fflate';
import { readFile, writeFile } from 'node:fs/promises';

const MASK = '********';

/** The spellings in which a secret turns up in logs, request bodies and traces. */
function forms(secret: string): string[] {
  const json = JSON.stringify(secret).slice(1, -1);
  return [...new Set([
    secret, json, JSON.stringify(json).slice(1, -1), encodeURIComponent(secret), new URLSearchParams({ s: secret }).toString().slice(2),
    Buffer.from(secret).toString('base64'), secret.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
  ])].sort((a, b) => b.length - a.length);
}

export function redactor(secrets: (string | null | undefined)[]): (text: string) => string {
  // One- and two-letter "passwords" would blank out ordinary text.
  const all = secrets.filter((s): s is string => !!s && s.length > 2).flatMap(forms);
  return (text) => all.reduce((t, form) => t.replaceAll(form, MASK), text);
}

/** Playwright traces keep typed values and request bodies, so they are rewritten before they leave the worker. */
export async function redactTrace(path: string, redact: (text: string) => string): Promise<Record<string, Uint8Array>> {
  const entries = unzipSync(await readFile(path));
  const out: Zippable = {};
  for (const [name, data] of Object.entries(entries)) {
    if (/\.(png|jpe?g|webp|gif|woff2?|ttf|webm|mp4)$/i.test(name)) { out[name] = [data, { level: 0 }]; continue; }
    const text = Buffer.from(data).toString('utf8');
    // Decoding damages binary data, so only entries that survive the round trip are text.
    if (Buffer.from(text).equals(data)) entries[name] = Buffer.from(redact(text));
    out[name] = entries[name]!;
  }
  await writeFile(path, zipSync(out));
  return entries;
}

/** Allure adds Google Analytics to every report. A report must not tell anyone outside that it was opened. */
export const withoutAnalytics = (html: string): string => html
  .replace(/<script[^>]*\ssrc="https:\/\/www\.googletagmanager\.com\/[^"]*"[^>]*>\s*<\/script>/g, '')
  .replace(/<script>\s*window\.dataLayer = (?:(?!<\/script>)[\s\S])*<\/script>/g, '');
