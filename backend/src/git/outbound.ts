import { lookup, Resolver } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

/** A problem with the other server, in words for the person who set it up. */
export class HostProblem extends Error {}

export interface Answer { status: number; body: unknown }
const LARGEST = 10_000_000;
const TIME_LIMIT = 15_000;

const blocked = new BlockList();
blocked.addSubnet('127.0.0.0', 8);
blocked.addSubnet('0.0.0.0', 8);
blocked.addSubnet('169.254.0.0', 16); // also the credential services of cloud providers
blocked.addAddress('::1', 'ipv6');
blocked.addAddress('::', 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');

export function isBlocked(address: string): boolean {
  if (isIP(address) === 4) return blocked.check(address);
  const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return blocked.check(mapped);
  // ::ffff:7f00:1 and the like reach an IPv4 address too. Nobody has to write a Git host that way.
  return /^::ffff:/i.test(address) || blocked.check(address, 'ipv6');
}

const local = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]] as const) local.addSubnet(net, bits);
local.addSubnet('fc00::', 7, 'ipv6');
const isLocal = (address: string): boolean => local.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
/**
 * For names of our own services. Docker answers within milliseconds for one that runs. For one that does not, the question goes to
 * the internet; `lookup` would then block one of the few threads that every other look-up needs.
 */
const inside = new Resolver({ timeout: 1000, tries: 1 });

/** The address to connect to. TestiQ's own services are refused, because the address is typed in by a person. */
async function resolve(host: string, own: string[]): Promise<{ address: string; family: number }> {
  const name = host.replace(/^\[|\]$/g, '');
  const all = (h: string) => lookup(h, { all: true, order: 'ipv4first' });
  const refused = () => new HostProblem(`${name} is a part of TestiQ itself or of this computer. Enter the address of your Git host.`);
  if (own.includes(name.toLowerCase())) throw refused();
  const found = await all(name).catch(() => { throw new HostProblem(`The server name ${name} cannot be found. Check the address and the internet connection.`); });
  if (found.some((a) => isBlocked(a.address))) throw refused();
  // Only an address of a private network can be one of ours.
  if (found.some((a) => isLocal(a.address))) {
    const mine = Object.values(networkInterfaces()).flatMap((n) => n ?? []).map((n) => n.address);
    const internal = (await Promise.all(own.map((h) => isIP(h) ? [h] : inside.resolve4(h).catch(() => [])))).flat();
    if (found.some((a) => mine.includes(a.address) || (internal as string[]).includes(a.address))) throw refused();
  }
  return found[0]!;
}

/** Sends one JSON request. Redirects are not followed, so a token never travels to another server. */
export async function send(url: URL, options: { method?: string; headers?: Record<string, string>; body?: unknown; own: string[] }): Promise<Answer> {
  const target = await resolve(url.hostname, options.own);
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  return new Promise((done, fail) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: options.method ?? 'GET', signal: AbortSignal.timeout(TIME_LIMIT),
      headers: { accept: 'application/json', 'user-agent': 'test-iq', ...options.headers, ...(body !== undefined && { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }) },
      // Connects to the checked address. A second look-up could lead somewhere else.
      lookup: (_name, o, answer) => { if (o.all) (answer as (e: null, a: object[]) => void)(null, [target]); else (answer as (e: null, a: string, f: number) => void)(null, target.address, target.family); },
    }, (res) => {
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (part: Buffer) => { parts.push(part); size += part.length; if (size > LARGEST) request.destroy(new HostProblem(`${url.hostname} sent too much data.`)); });
      res.on('error', fail);
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        try { done({ status: res.statusCode!, body: text ? JSON.parse(text) : null }); } catch { done({ status: res.statusCode!, body: undefined }); }
      });
    });
    request.on('error', (e: Error) => fail(e instanceof HostProblem ? e
      : new HostProblem(e.name === 'TimeoutError' || e.name === 'AbortError' ? `${url.hostname} did not answer within ${TIME_LIMIT / 1000} seconds.` : `No connection to ${url.hostname}: ${e.message}`)));
    request.end(body);
  });
}
