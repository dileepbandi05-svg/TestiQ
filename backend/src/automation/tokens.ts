import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Tokens are random 256-bit values, so a plain hash is enough to store them. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();
export const sameToken = (given: string | undefined, expected: string): boolean =>
  timingSafeEqual(hashToken(given ?? ''), hashToken(expected));
