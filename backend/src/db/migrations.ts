import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type pg from 'pg';

/**
 * Applies every not-yet-applied .sql file in `dir`, in name order, one transaction each.
 * An applied file that later changed is an error: write a new migration instead.
 */
export async function applySql(client: pg.Client, dir: string, kind: 'migration' | 'seed'): Promise<string[]> {
  await client.query(`CREATE TABLE IF NOT EXISTS public.schema_history (
    kind text NOT NULL, name text NOT NULL, checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (kind, name))`);
  await client.query('SELECT pg_advisory_lock(727001)');
  try {
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM public.schema_history WHERE kind = $1', [kind]);
    const applied = new Map(rows.map((r) => [r.name, r.checksum]));
    const done: string[] = [];
    for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      // Normalised so a Windows checkout with CRLF endings has the same checksum.
      const sql = (await readFile(join(dir, name), 'utf8')).replace(/\r\n/g, '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = applied.get(name);
      if (previous === checksum) continue;
      if (previous) throw new Error(`${kind} ${name} was changed after it was applied`);
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO public.schema_history (kind, name, checksum) VALUES ($1, $2, $3)', [kind, name, checksum]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`${kind} ${name} failed: ${(error as Error).message}`, { cause: error });
      }
      done.push(name);
    }
    return done;
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)');
  }
}
