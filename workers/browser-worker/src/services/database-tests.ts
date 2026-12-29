import { isIP } from 'node:net';
import mysql from 'mysql2';
import pg from 'pg';
import type { Job, Reporter } from '../api.js';
import { runSuite, TimeLimit, type Answer, type Definition } from './suite.js';
import { resolveTarget, type Address } from './target.js';
import { bind, type Variables } from './variables.js';

export interface DatabaseDefinition extends Definition { sql: string }
type Connection = NonNullable<Job['connection']>;
interface Rows { columns: string[]; rows: unknown[][]; more: boolean }
/** One open connection. Every query runs in a transaction that cannot write and is always rolled back. */
interface Session { query(sql: string, variables: Variables, timeoutMs: number): Promise<Rows>; destroy(): void }

export const ROW_LIMIT = 1000;
const EVIDENCE_ROWS = 20;
const CONNECT_MS = 10_000;

export async function runDatabaseTests(job: Job, reporter: Reporter): Promise<void> {
  const c = job.connection;
  if (!c) throw new Error('The database connection of these tests was deleted.');
  reporter.log('system', `Running ${job.settings.tests.length} database tests of "${job.settings.collection}" against ${c.engine} ${c.host}:${c.port}/${c.database}, reading only`);
  const database = new Database(c, reporter.stop.signal);
  try {
    await runSuite<DatabaseDefinition>(job, reporter, c.engine === 'mysql' ? 'MySQL' : 'PostgreSQL', (d, v) => database.run(d, v));
  } finally {
    database.close();
  }
}

export class Database {
  private session?: Session;
  private readonly stop = () => this.close();

  constructor(private readonly connection: Connection, private readonly signal: AbortSignal, private readonly resolve: (host: string) => Promise<Address> = resolveTarget) {
    signal.addEventListener('abort', this.stop, { once: true });
  }

  async run(d: DatabaseDefinition, variables: Variables): Promise<Answer> {
    if (!this.session) {
      const address = await this.resolve(this.connection.host);
      this.session = await (this.connection.engine === 'mysql' ? openMysql : openPostgres)(this.connection, address)
        .catch((e: Error) => { throw new Error(`Cannot connect to ${this.connection.host}:${this.connection.port}: ${e.message || (e as { code?: string }).code}`); });
      if (this.signal.aborted) this.close();
    }
    const started = performance.now();
    let late = false;
    // The database gets the same limit. This one also ends a connection that no longer answers.
    const timer = setTimeout(() => { late = true; this.close(); }, d.timeoutMs + 1000);
    try {
      const result = await this.session!.query(d.sql.trim().replace(/;\s*$/, ''), variables, d.timeoutMs);
      const duration = Math.round(performance.now() - started);
      // MySQL ends some functions, such as SLEEP, at the limit without reporting an error.
      if (duration > d.timeoutMs) late = true;
      if (late) throw new Error('late');
      return answer(d.sql.trim(), result, duration);
    } catch (e) {
      const code = String((e as { code?: string | number }).code);
      // PostgreSQL, MySQL and MariaDB, whose number the driver does not know by name.
      if (late || code === '57014' || [3024, 1969].includes((e as { errno?: number }).errno ?? 0)) throw new TimeLimit(`The query did not finish within ${d.timeoutMs} ms.`);
      if (['25006', 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION'].includes(code)) throw new Error('Database tests can only read. This statement would change data.');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  close(): void {
    this.signal.removeEventListener('abort', this.stop);
    this.session?.destroy();
    this.session = undefined;
  }
}

const tlsOf = (c: Connection) => c.tls === 'off' ? undefined : { rejectUnauthorized: c.tls === 'verify', ...(!isIP(c.host) && { servername: c.host }) };

/** Numbers and true/false become values, everything else stays as PostgreSQL writes it. */
const PG_VALUES: Record<number, (v: string) => unknown> = { 16: (v) => v === 't', 21: Number, 23: Number, 700: Number, 701: Number };

async function openPostgres(c: Connection, address: Address): Promise<Session> {
  const client = new pg.Client({
    host: address.address, port: c.port, database: c.database, user: c.username, password: c.password ?? undefined, ssl: tlsOf(c) ?? false,
    connectionTimeoutMillis: CONNECT_MS, application_name: 'TestiQ', types: { getTypeParser: ((oid: number) => PG_VALUES[oid] ?? ((v: string) => v)) as never },
  });
  client.on('error', () => { /* the query in progress reports it */ });
  await client.connect();
  return {
    async query(sql, variables, timeoutMs) {
      const { text, values } = bind(sql, variables, (n) => `$${n}`);
      await client.query('BEGIN TRANSACTION READ ONLY');
      try {
        await client.query(`SET LOCAL statement_timeout = ${Math.trunc(timeoutMs)}`);
        // A cursor accepts nothing but one query, and leaves the rows that are not needed on the server.
        // The extended protocol refuses a second statement after a semicolon.
        await client.query({ text: `DECLARE test_iq NO SCROLL CURSOR FOR ${text}`, values, queryMode: 'extended' } as pg.QueryConfig);
        const { rows, fields } = await client.query<unknown[]>({ text: `FETCH ${ROW_LIMIT + 1} FROM test_iq`, rowMode: 'array' });
        return { columns: fields.map((f) => f.name), rows: rows.slice(0, ROW_LIMIT), more: rows.length > ROW_LIMIT };
      } finally {
        await client.query('ROLLBACK').catch(() => { /* the connection is gone */ });
      }
    },
    destroy: () => { (client as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy(); },
  };
}

/** MySQL has no cursor to lean on, and a read-only transaction does not stop INTO OUTFILE, so the statement is looked at as well. */
export function requireReading(sql: string): void {
  if (/\/\*M?!/.test(sql)) throw new Error('Comments that MySQL executes are not allowed.');
  const plain = sql.replace(/'(?:[^'\\]|''|\\.)*'|"(?:[^"\\]|""|\\.)*"|`[^`]*`/g, "''").replace(/--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g, ' ').trim();
  if (!/^\(*\s*(select|with|show|describe|desc|explain|values|table)\b/i.test(plain) || /\binto\b/i.test(plain)) {
    throw new Error('Database tests can only read. Begin with SELECT, WITH, SHOW or EXPLAIN, and leave out INTO.');
  }
}

async function openMysql(c: Connection, address: Address): Promise<Session> {
  const connection = mysql.createConnection({
    host: address.address, port: c.port, database: c.database, user: c.username, password: c.password ?? undefined, ssl: tlsOf(c),
    connectTimeout: CONNECT_MS, dateStrings: true, supportBigNumbers: true, bigNumberStrings: false, multipleStatements: false,
  });
  connection.on('error', () => { /* the query in progress reports it */ });
  const run = (sql: string) => new Promise<void>((resolve, reject) => { connection.query(sql, (e) => { if (e) reject(e); else resolve(); }); });
  await new Promise<void>((resolve, reject) => { connection.connect((e) => { if (e) reject(e); else resolve(); }); });
  let gone: ((e: Error) => void) | undefined;
  return {
    async query(sql, variables, timeoutMs) {
      requireReading(sql);
      const { text, values } = bind(sql, variables, () => '?');
      // MySQL and MariaDB name this setting differently, and count in different units.
      await run(`SET SESSION max_execution_time = ${Math.trunc(timeoutMs)}`).catch(() => run(`SET SESSION max_statement_time = ${timeoutMs / 1000}`)).catch(() => { /* the worker's own limit remains */ });
      await run('START TRANSACTION READ ONLY');
      try {
        // The extra rows are not wanted, so the server stops after them.
        await run(`SET SESSION sql_select_limit = ${ROW_LIMIT + 1}`);
        const result = await new Promise<{ rows: unknown[][]; columns: string[] }>((resolve, reject) => {
          gone = reject;
          connection.execute({ sql: text, values, rowsAsArray: true }, (e, rows, fields) => {
            if (e) reject(e); else resolve({ rows: rows as unknown as unknown[][], columns: (fields ?? []).map((f) => f.name) });
          });
        });
        return { columns: result.columns, rows: result.rows.slice(0, ROW_LIMIT), more: result.rows.length > ROW_LIMIT };
      } finally {
        gone = undefined;
        if (!closed(connection)) await run('ROLLBACK').catch(() => { /* the connection is gone */ });
      }
    },
    destroy: () => { connection.destroy(); gone?.(new Error('The connection was closed.')); },
  };
}
const closed = (connection: mysql.Connection): boolean => !!(connection as unknown as { _closing?: boolean })._closing;

function answer(sql: string, { columns, rows, more }: Rows, durationMs: number): Answer {
  const column = (name: string): number => {
    const wanted = name.trim();
    const at = columns.indexOf(wanted);
    const index = at >= 0 ? at : columns.findIndex((c) => c.toLowerCase() === wanted.toLowerCase());
    if (index < 0) throw new Error(`the query has no column ${wanted}. It has ${columns.join(', ')}.`);
    return index;
  };
  const count = more ? `more than ${ROW_LIMIT}` : String(rows.length);
  const shown = rows.slice(0, EVIDENCE_ROWS).map((r) => r.map((v) => v === null ? 'NULL' : typeof v === 'string' ? v : JSON.stringify(v)).join(' | '));
  return {
    title: `The query returned ${count} ${rows.length === 1 ? 'row' : 'rows'} in ${durationMs} ms`, durationMs,
    evidence: `${sql}\n\n${count} rows, ${durationMs} ms\n\n${columns.join(' | ')}\n${shown.join('\n')}${rows.length > EVIDENCE_ROWS ? '\n[further rows are not kept]' : ''}`,
    read: ({ type, target = '', operator, value }) => {
      if (type === 'time') return durationMs;
      if (type === 'value') { const index = column(target); return rows[0]?.[index]; }
      if (more && !(type === 'rows' && operator === 'greater' && Number(value) <= ROW_LIMIT)) {
        throw new Error(`the query returned more than ${ROW_LIMIT} rows. Count or limit them in the query.`);
      }
      if (type === 'rows') return rows.length;
      const index = column(target);
      return rows.map((r) => r[index]);
    },
  };
}
