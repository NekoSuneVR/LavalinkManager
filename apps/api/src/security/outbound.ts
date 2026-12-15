import { lookup as dnsLookup } from 'node:dns';
import { type IncomingMessage, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

import { badRequest } from '../errors.js';

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv4');
}

const publicIpv6 = new BlockList();
publicIpv6.addSubnet('2000::', 3, 'ipv6');
const blockedIpv6 = new BlockList();
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  blockedIpv6.addSubnet(network, prefix, 'ipv6');
}

/** True for addresses on the public internet. IPv4-mapped and translated IPv6 is refused. */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !blocked.check(address, 'ipv4');
    case 6:
      return publicIpv6.check(address, 'ipv6') && !blockedIpv6.check(address, 'ipv6');
    default:
      return false;
  }
}

/** Checks the addresses that will really be used, so DNS cannot change between check and use. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, '', 0);
      return;
    }
    const [first] = addresses;
    if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
      callback(new Error(`${hostname} resolves to a private or reserved address`), '', 0);
    } else if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, first.address, first.family);
    }
  });
};

export interface OutboundOptions {
  readonly method?: 'GET' | 'HEAD' | 'POST';
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  /** Host names (with port, if not the default) that an administrator allowed explicitly. */
  readonly allowedPrivateHosts?: readonly string[];
}

export interface OutboundResponse {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
}

async function collect(response: IncomingMessage, maxBytes: number): Promise<OutboundResponse> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Response is too large');
    chunks.push(chunk);
  }
  return {
    status: response.statusCode ?? 0,
    headers: response.headers,
    body: Buffer.concat(chunks),
  };
}

function send(url: URL, options: OutboundOptions): Promise<IncomingMessage> {
  const allowPrivate = options.allowedPrivateHosts?.includes(url.host) ?? false;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  // Node skips the lookup function for literal addresses.
  if (!allowPrivate && isIP(hostname) !== 0 && !isPublicAddress(hostname)) {
    return Promise.reject(badRequest('blocked_address', 'Private addresses are not allowed'));
  }
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      {
        method: options.method ?? 'GET',
        headers: { 'user-agent': 'lavalink-manager', ...options.headers },
        signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
        ...(allowPrivate ? {} : { lookup: publicLookup }),
      },
      resolve,
    );
    outgoing.on('error', reject);
    outgoing.end(options.body);
  });
}

/** Use for every address that a user can influence. Each redirect is checked again. */
export async function fetchOutbound(
  address: string | URL,
  options: OutboundOptions = {},
): Promise<OutboundResponse> {
  const response = await openOutbound(address, options);
  return collect(response, options.maxBytes ?? 5 * 1024 * 1024);
}

/** The same for large files. The caller has to read the answer to its end, and limit its size. */
export async function openOutbound(
  address: string | URL,
  options: OutboundOptions = {},
): Promise<IncomingMessage> {
  let url = new URL(address);
  let current = options;
  for (let redirects = 0; ; redirects += 1) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw badRequest('blocked_address', 'Only http and https addresses are allowed');
    }
    if (url.username || url.password) {
      throw badRequest('blocked_address', 'Addresses must not contain credentials');
    }
    const response = await send(url, current);
    const { location } = response.headers;
    const status = response.statusCode ?? 0;
    if (status < 300 || status >= 400 || location === undefined) return response;
    response.destroy();
    if (redirects >= (options.maxRedirects ?? 3)) throw new Error('Too many redirects');
    const next = new URL(location, url);
    // Never repeat a body, or send credentials to a different site.
    const { headers, ...rest } = current;
    delete rest.body;
    current = {
      ...rest,
      method: 'GET',
      ...(next.origin === url.origin && headers ? { headers } : {}),
    };
    url = next;
  }
}
