import { z } from 'zod';

/**
 * IP addresses as numbers. Used by the dashboard too, so nothing from Node.js is needed. These
 * rules decide what counts as public, so a mistake could expose a server without a warning.
 */
interface Parsed {
  readonly version: 4 | 6;
  readonly value: bigint;
}

function parseIpv4(text: string): bigint | null {
  if (!z.ipv4().safeParse(text).success) return null;
  return text.split('.').reduce((sum, part) => (sum << 8n) + BigInt(part), 0n);
}

/** The URL parser writes every IPv6 address in one standard form, also those ending in IPv4. */
const shortIpv6 = (text: string) => new URL(`http://[${text}]`).hostname.slice(1, -1);

function parse(text: string): Parsed | null {
  const ipv4 = parseIpv4(text);
  if (ipv4 !== null) return { version: 4, value: ipv4 };
  if (!z.ipv6().safeParse(text).success) return null;
  const [head = '', tail] = shortIpv6(text).split('::');
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const first = groups(head);
  const last = groups(tail ?? '');
  const missing = tail === undefined ? 0 : 8 - first.length - last.length;
  const all = [...first, ...Array.from({ length: missing }, () => '0'), ...last];
  const value = all.reduce((sum, group) => (sum << 16n) + BigInt(`0x${group}`), 0n);
  // An IPv4 address on an IPv6 socket is that IPv4 address.
  if (value >> 32n === 0xffffn) return { version: 4, value: value & 0xffffffffn };
  return { version: 6, value };
}

/** The one way of writing an address, so that it can be compared as text. */
export function normaliseAddress(text: string): string {
  const parsed = parse(text);
  if (!parsed) return text;
  if (parsed.version === 6) return shortIpv6(text);
  return [24n, 16n, 8n, 0n].map((shift) => String((parsed.value >> shift) & 255n)).join('.');
}

export const ipAddressSchema = z
  .union([z.ipv4(), z.ipv6()], { error: 'Not a valid IP address' })
  .overwrite(normaliseAddress);
export const subnetSchema = z.union([z.cidrv4(), z.cidrv6()], {
  error: 'Use the form 172.30.0.0/24',
});

export const isIpv6 = (address: string): boolean => address.includes(':');

export function inSubnet(address: string, subnet: string): boolean {
  const [network = '', prefix = ''] = subnet.split('/');
  const a = parse(address);
  const b = parse(network);
  if (!a || a.version !== b?.version) return false;
  const shift = BigInt((a.version === 4 ? 32 : 128) - Number(prefix));
  return a.value >> shift === b.value >> shift;
}

const localRanges = ['127.0.0.0/8', '::1/128'];
const privateRanges = [
  '10.0.0.0/8',
  '100.64.0.0/10',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.168.0.0/16',
  'fc00::/7',
  'fe80::/10',
];

export const exposures = ['local', 'private', 'public', 'all'] as const;
/**
 * Who can reach a port that is published on this address. `local`: programs on the host. `private`:
 * the local network or a VPN. `all`: every address of the host, so also its public ones.
 */
export type Exposure = (typeof exposures)[number];

export function exposureOf(address: string): Exposure {
  const plain = normaliseAddress(address);
  if (plain === '0.0.0.0' || plain === '::') return 'all';
  if (localRanges.some((subnet) => inSubnet(plain, subnet))) return 'local';
  return privateRanges.some((subnet) => inSubnet(plain, subnet)) ? 'private' : 'public';
}

/** Anybody on the internet may be able to connect, so an administrator has to agree first. */
export const isExposed = (address: string): boolean =>
  ['public', 'all'].includes(exposureOf(address));

/** `0.0.0.0` covers every IPv4 address, and `::` normally covers IPv4 as well. */
const covers = (a: string, b: string) => a === b || a === '::' || (a === '0.0.0.0' && !isIpv6(b));
export const addressesOverlap = (a: string, b: string): boolean => covers(a, b) || covers(b, a);

/** For example `127.0.0.1:2333` or `[::1]:2333`. */
export const socketText = (address: string, port: number): string =>
  isIpv6(address) ? `[${address}]:${port}` : `${address}:${port}`;
