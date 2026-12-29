import { request as http, type Agent, type IncomingMessage } from 'node:http';
import { request as https } from 'node:https';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import type { Job, Reporter } from '../api.js';
import { readPath } from './checks.js';
import { runSuite, TimeLimit, type Answer, type Definition } from './suite.js';
import { resolveTarget, type Address } from './target.js';
import type { Variables } from './variables.js';

export interface RequestDefinition {
  method: string; path: string; headers: { name: string; value: string }[]; auth: 'none' | 'basic'; bodyType: 'none' | 'json' | 'form' | 'text'; body: string;
  followRedirects: boolean; verifyCertificate: boolean; timeoutMs: number;
}
export interface ApiDefinition extends Definition, RequestDefinition {}
/** Connections that are used again. Without them every request opens its own. */
type Agents = { http: Agent; https: Agent };
interface Response { status: number; statusText: string; headers: Record<string, string>; setCookies: string[]; body: Buffer }

const LIMIT = 5_000_000;
const EVIDENCE = 100_000;
const TYPES: Record<string, string> = { json: 'application/json', form: 'application/x-www-form-urlencoded', text: 'text/plain; charset=utf-8' };

export function runApiTests(job: Job, reporter: Reporter): Promise<void> {
  const client = new ApiClient(job, { hide: (s) => reporter.hide(s), signal: reporter.stop.signal });
  reporter.log('system', `Running ${job.settings.tests.length} API tests of "${job.settings.collection}" against ${job.environment.name} (${job.environment.baseUrl})`);
  return runSuite<ApiDefinition>(job, reporter, 'API', (definition, variables) => client.send(definition, variables));
}

/** Joins the environment's address, which may have a path of its own, with the path of a test. */
export function addressOf(baseUrl: string, path: string): URL {
  const base = new URL(baseUrl);
  const url = new URL(`${base.origin}${base.pathname.replace(/\/$/, '')}${path}`);
  if (url.origin !== base.origin) throw new Error('The path leads to another server.');
  return url;
}

export class ApiClient {
  /** Cookies by server, kept from one test to the next like in a browser. */
  private readonly cookies = new Map<string, Map<string, string>>();

  constructor(
    private readonly job: Pick<Job, 'environment'>, private readonly options: { hide: (secret: string) => void; signal: AbortSignal; agents?: Agents },
    private readonly resolve: (host: string) => Promise<Address> = resolveTarget,
  ) {}

  async send(d: RequestDefinition, v: Variables): Promise<Answer> {
    let url = addressOf(this.job.environment.baseUrl, v.fill(d.path, encodeURIComponent));
    let method = d.method;
    let headers: Record<string, string> = { accept: '*/*', 'user-agent': 'TEST-IQ', 'accept-encoding': 'identity' };
    let body = d.bodyType === 'none' ? undefined : Buffer.from(bodyOf(d, v));
    if (body) headers['content-type'] = TYPES[d.bodyType]!;
    if (d.auth === 'basic') {
      const credentials = Buffer.from(`${v.get('username')}:${v.get('password')}`).toString('base64');
      this.options.hide(credentials);
      headers['authorization'] = `Basic ${credentials}`;
    }
    for (const h of d.headers) {
      const value = v.fill(h.value);
      if (/[\r\n]/.test(value)) throw new Error(`The value of the header ${h.name} has more than one line.`);
      headers[h.name.toLowerCase()] = value;
    }
    const title = `${d.method} ${url.href}`;
    const started = performance.now();
    const time = new AbortController();
    const timer = setTimeout(() => time.abort(), d.timeoutMs);
    const signal = AbortSignal.any([time.signal, this.options.signal]);
    try {
      for (let hop = 0; ; hop++) {
        const address = await this.resolve(url.hostname);
        const cookie = headers['cookie'] ?? this.cookieHeader(url);
        const res = await exchange(url, address, method, { ...headers, ...(cookie && { cookie }), ...(body && { 'content-length': String(body.length) }) }, body, signal, d.verifyCertificate, this.options.agents);
        this.keepCookies(url, res.setCookies);
        const location = res.headers['location'];
        if (!d.followRedirects || ![301, 302, 303, 307, 308].includes(res.status) || !location) return answer(title, url, res, performance.now() - started);
        if (hop >= 10) throw new Error('The server redirected more than 10 times.');
        const next = new URL(location, url);
        if (!/^https?:$/.test(next.protocol)) throw new Error(`The server redirected to ${next.protocol}, which cannot be opened.`);
        const keepsBody = res.status === 307 || res.status === 308;
        if (!keepsBody && !['GET', 'HEAD'].includes(method)) { method = 'GET'; body = undefined; delete headers['content-type']; }
        if (next.origin !== url.origin) {
          // Another server must not get the sign-in or the data meant for this one.
          if (body) throw new Error(`The server redirected the request with its data to another server, ${next.origin}.`);
          headers = { accept: '*/*', 'user-agent': 'TEST-IQ', 'accept-encoding': 'identity' };
        }
        url = next;
      }
    } catch (e) {
      if (time.signal.aborted && !this.options.signal.aborted) throw new TimeLimit(`${title}: no complete answer within ${d.timeoutMs} ms.`);
      throw new Error(`${title}: ${reason(e)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private cookieHeader(url: URL): string | undefined {
    const jar = this.cookies.get(url.host);
    return jar?.size ? [...jar].map(([k, value]) => `${k}=${value}`).join('; ') : undefined;
  }
  private keepCookies(url: URL, lines: string[]): void {
    const jar = this.cookies.get(url.host) ?? new Map<string, string>();
    this.cookies.set(url.host, jar);
    for (const line of lines) {
      const [pair = '', ...attributes] = line.split(';');
      const at = pair.indexOf('=');
      if (at < 1) continue;
      const [name, value] = [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
      const attribute = (key: string) => attributes.map((a) => a.trim()).find((a) => a.toLowerCase().startsWith(`${key}=`))?.slice(key.length + 1);
      const age = attribute('max-age');
      const expires = attribute('expires');
      const gone = age !== undefined ? Number(age) <= 0 : expires !== undefined && Date.parse(expires) <= Date.now();
      if (gone) jar.delete(name); else jar.set(name, value);
      if (value.length >= 8) this.options.hide(value);
    }
  }
}

function bodyOf(d: RequestDefinition, v: Variables): string {
  if (d.bodyType !== 'json') return v.fill(d.body, d.bodyType === 'form' ? encodeURIComponent : undefined);
  const text = v.fill(d.body, (value) => JSON.stringify(value).slice(1, -1));
  try { JSON.parse(text); } catch (e) { throw new Error(`The body is not valid JSON: ${(e as Error).message}`); }
  return text;
}

function exchange(url: URL, address: Address, method: string, headers: Record<string, string>, body: Buffer | undefined, signal: AbortSignal, verify: boolean, agents?: Agents): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http)(url, {
      method, headers, signal, agent: agents ? agents[url.protocol === 'https:' ? 'https' : 'http'] : false, rejectUnauthorized: verify,
      // Connects to the address that was checked. Node asks for one address or for a list.
      lookup: (_host, options, done) => { if (options.all) (done as unknown as (e: null, a: Address[]) => void)(null, [address]); else done(null, address.address, address.family); },
    }, (res) => { read(res).then(resolve, reject); });
    req.on('error', reject);
    req.end(body);
  });
}

async function read(res: IncomingMessage): Promise<Response> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > LIMIT) { res.destroy(); throw new Error('the answer is larger than 5 MB.'); }
    chunks.push(chunk);
  }
  let body = Buffer.concat(chunks) as Buffer;
  const unpack = { gzip: gunzipSync, 'x-gzip': gunzipSync, deflate: inflateSync, br: brotliDecompressSync }[res.headers['content-encoding'] ?? ''];
  if (unpack && body.length) body = unpack(body, { maxOutputLength: LIMIT });
  const headers = Object.fromEntries(Object.entries(res.headers).map(([k, value]) => [k, Array.isArray(value) ? value.join(', ') : value ?? '']));
  return { status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', headers, setCookies: res.headers['set-cookie'] ?? [], body };
}

function answer(title: string, url: URL, res: Response, ms: number): Answer {
  const durationMs = Math.round(ms);
  // A load test reads only the status, so text is made when someone asks for it.
  let decoded: string | undefined;
  const text = (): string => decoded ??= res.body.toString('utf8');
  let json: { value: unknown } | undefined;
  const parsed = (): unknown => {
    if (!json) try { json = { value: JSON.parse(text()) }; } catch { throw new Error('the answer is not JSON.'); }
    return json.value;
  };
  const headers = (): string => Object.entries(res.headers).filter(([k]) => k !== 'set-cookie').map(([k, value]) => `${k}: ${value}`).join('\n');
  return {
    title: `${title} answered ${res.status} in ${durationMs} ms`, durationMs,
    get evidence() { return `${title}\n${title.endsWith(url.href) ? '' : `Redirected to ${url.href}\n`}\n${res.status} ${res.statusText}, ${durationMs} ms\n${headers()}\n\n${res.body.includes(0) ? `[${res.body.length} bytes that are not text]` : text().length > EVIDENCE ? `${text().slice(0, EVIDENCE)}\n[cut]` : text()}`; },
    read: ({ type, target = '' }) => {
      switch (type) {
        case 'status': return res.status;
        case 'time': return durationMs;
        case 'header': return res.headers[target.trim().toLowerCase()];
        case 'json': return readPath(parsed(), target);
        default: return text();
      }
    },
  };
}

const REASONS: Record<string, string> = {
  ECONNREFUSED: 'nothing answers at this address. Is the application running?', ECONNRESET: 'the server closed the connection.', EHOSTUNREACH: 'the server cannot be reached.',
  ENETUNREACH: 'the server cannot be reached.', ETIMEDOUT: 'the server did not answer.', DEPTH_ZERO_SELF_SIGNED_CERT: 'the certificate is self-signed. Choose "Accept any" for the certificate if that is expected.',
  SELF_SIGNED_CERT_IN_CHAIN: 'the certificate comes from an unknown authority.', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'the certificate comes from an unknown authority.', CERT_HAS_EXPIRED: 'the certificate has expired.',
};
const reason = (e: unknown): string => REASONS[(e as { code?: string }).code ?? ''] ?? (e instanceof Error ? e.message : String(e));
