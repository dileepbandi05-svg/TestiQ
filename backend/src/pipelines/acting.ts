import { randomUUID } from 'node:crypto';
import { ForbiddenException, HttpException } from '@nestjs/common';
import type { AppRequest } from '../common/http.js';
import type { Db } from '../db/db.service.js';

/** A request that nobody sent: the server acts with the present rights of this person, no more. */
export async function actingAs(db: Db, userId: string | null): Promise<AppRequest> {
  const user = userId ? (await db.as(userId, (tx) => tx.query<{ id: string; email: string; displayName: string; role: string; permissions: string[] }>(
    `SELECT u.id, u.email, u.display_name AS "displayName", u.role_key AS role, ARRAY(SELECT permission_key FROM role_permissions WHERE role_key = u.role_key) AS permissions
     FROM users u WHERE u.id = $1 AND u.is_active`, [userId]))).rows[0] : undefined;
  if (!user) throw new ForbiddenException('The account whose rights this uses is deactivated. Someone else has to save it again.');
  return { actor: user, requestId: randomUUID() } as AppRequest;
}

/** The message for a person, or undefined for a fault of ours. */
export function reasonOf(error: unknown): string | undefined {
  if (!(error instanceof HttpException) || error.getStatus() >= 500) return undefined;
  const body = error.getResponse() as string | { message?: string | string[] };
  const message = typeof body === 'string' ? body : body.message;
  return Array.isArray(message) ? message.join('. ') : message;
}
