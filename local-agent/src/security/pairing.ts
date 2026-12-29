import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/** A new key for every start. Only the process that started the agent can read it, through a private pipe. */
export const newKey = (): string => randomBytes(32).toString('base64url');

export function sameKey(given: unknown, key: string): boolean {
  const a = Buffer.from(typeof given === 'string' ? given : '');
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Web pages can open connections to this computer too. They always send an Origin, and DNS tricks show in Host. */
export function fromEditor(req: IncomingMessage, port: number): boolean {
  return req.headers.origin === undefined && req.headers.host === `127.0.0.1:${port}`;
}
