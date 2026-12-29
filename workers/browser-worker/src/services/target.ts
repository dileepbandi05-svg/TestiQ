import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export interface Address { address: string; family: number }

const blocked = new BlockList();
blocked.addSubnet('127.0.0.0', 8);
blocked.addSubnet('0.0.0.0', 8);
blocked.addSubnet('169.254.0.0', 16); // also the credential services of cloud providers
blocked.addAddress('::1', 'ipv6');
blocked.addAddress('::', 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');

/** IPv4 inside IPv6, such as ::ffff:127.0.0.1, is judged as the IPv4 address it reaches. */
export function isBlocked(address: string): boolean {
  if (isIP(address) === 4) return blocked.check(address);
  const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return blocked.check(mapped);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex) { const n = parseInt(hex[1]!, 16) * 65536 + parseInt(hex[2]!, 16); return blocked.check([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')); }
  return blocked.check(address, 'ipv6');
}

const hostOf = (url: string | undefined): string[] => { try { return url ? [new URL(url).hostname] : []; } catch { return []; } };

/**
 * The address a test may connect to. TestiQ's own services share a network with this worker and are refused. The caller
 * must connect to exactly this address, so that a second look-up cannot lead somewhere else.
 */
export async function resolveTarget(host: string, own = [...hostOf(process.env['QORVEX_SERVER_URL']), ...hostOf(process.env['QUEUE_URL'])]): Promise<Address> {
  const name = host.replace(/^\[|\]$/g, '');
  const find = (h: string): Promise<Address[]> => lookup(h, { all: true, order: 'ipv4first' });
  const found = await find(name).catch(() => { throw new Error(`The server name ${name} cannot be found.`); });
  if (found.some((a) => isBlocked(a.address))) {
    throw new Error(`${name} is this worker itself, not your computer. For an application on the computer that runs TestiQ, use host.docker.internal as the server name.`);
  }
  const internal = (await Promise.all(own.map((h) => find(h).catch(() => [])))).flat().map((a) => a.address);
  if (found.some((a) => internal.includes(a.address))) throw new Error(`${name} is a part of TestiQ itself and cannot be tested.`);
  return found[0]!;
}
