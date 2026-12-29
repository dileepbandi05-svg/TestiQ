import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { NextFunction, Request, Response } from 'express';
import pg from 'pg';

/** The signed-in user, resolved from the database on every request. */
export interface Actor {
  id: string;
  email: string;
  displayName: string;
  role: string;
  permissions: string[];
  /** Set when the request comes from an editor extension: its sign-in session. */
  editorSession?: string;
}

export interface AppRequest extends Request {
  requestId: string;
  actor: Actor;
}

export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  pageSize: number = 25;

  /** Case-insensitive text search. */
  @IsOptional() @IsString() @MaxLength(100)
  search?: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** Turns user text into a safe ILIKE pattern. */
export function likePattern(search?: string): string | null {
  return search ? `%${search.replace(/[\\%_]/g, '\\$&')}%` : null;
}

export function requestId(req: Request, res: Response, next: NextFunction): void {
  (req as AppRequest).requestId = randomUUID();
  res.setHeader('X-Request-Id', (req as AppRequest).requestId);
  next();
}

const TITLES: Record<number, string> = {
  400: 'Invalid request', 401: 'Sign-in required', 403: 'Not allowed',
  404: 'Not found', 409: 'Conflict', 429: 'Too many requests',
};

/** Every error leaves the API as application/problem+json (RFC 9457) with a request id. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(error: unknown, host: ArgumentsHost): void {
    const req = host.switchToHttp().getRequest<AppRequest>();
    const res = host.switchToHttp().getResponse<Response>();
    const { status, detail, errors } = describe(error);
    if (status >= 500) {
      this.logger.error(`${req.requestId} ${req.method} ${req.path}`, error instanceof Error ? error.stack : String(error));
    }
    res.status(status).type('application/problem+json').send(JSON.stringify({
      type: 'about:blank',
      title: TITLES[status] ?? (status >= 500 ? 'Something went wrong' : 'Request failed'),
      status, detail, errors, requestId: req.requestId,
    }));
  }
}

function describe(error: unknown): { status: number; detail?: string; errors?: string[] } {
  if (error instanceof HttpException) {
    const body = error.getResponse() as string | { message?: string | string[] };
    const message = typeof body === 'string' ? body : body.message;
    return Array.isArray(message)
      ? { status: error.getStatus(), detail: 'Some fields are not valid.', errors: message }
      : { status: error.getStatus(), detail: message };
  }
  if (error instanceof pg.DatabaseError) {
    switch (error.code) {
      case '23505': return { status: 409, detail: 'A record with the same key or name already exists.' };
      case '23503': return { status: 409, detail: 'A related record does not exist.' };
      case '23514': return { status: 400, detail: 'A value is outside the allowed range.' };
      case 'QX001': return { status: 409, detail: 'This execution is finished and can no longer be changed.' };
      case 'QX002': return { status: 409, detail: 'This suggestion is already decided.' };
      case '42501': return { status: 403, detail: 'You do not have permission to do this.' };
    }
  }
  // Body-parser failures carry a 4xx status.
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) return { status, detail: 'The request could not be read.' };
  return { status: 500, detail: 'The error was logged. Quote the request id when reporting it.' };
}
