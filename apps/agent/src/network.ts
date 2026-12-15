import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

import type { HostAddress } from '@lavalink-manager/shared';

import { OperationError } from './errors.js';

const ranges = (subnets: readonly (readonly [string, number, 'ipv4' | 'ipv6'])[]) => {
  const list = new BlockList();
  for (const [network, prefix, family] of subnets) list.addSubnet(network, prefix, family);
  return (address: string) => list.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
};

const isLoopback = ranges([
  ['127.0.0.0', 8, 'ipv4'],
  ['::1', 128, 'ipv6'],
]);
const isLinkLocal = ranges([
  ['169.254.0.0', 16, 'ipv4'],
  ['fe80::', 10, 'ipv6'],
]);
/** Tailscale gives out addresses in the range for carrier NAT, and in its own IPv6 range. */
const isTailscale = ranges([
  ['100.64.0.0', 10, 'ipv4'],
  ['fd7a:115c:a1e0::', 48, 'ipv6'],
]);
const isPrivate = ranges([
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['fc00::', 7, 'ipv6'],
]);

/** Null for loopback, which is not an address of the host to others. */
export function classifyAddress(
  interfaceName: string,
  address: string,
): HostAddress['kind'] | null {
  if (isLoopback(address)) return null;
  if (/^(docker|br-|veth)/.test(interfaceName)) return 'docker';
  if (isLinkLocal(address)) return 'link-local';
  // Providers also use the carrier NAT range, so the name of the interface matters for IPv4.
  if (isTailscale(address) && (isIP(address) === 6 || /^(tailscale|ts)/i.test(interfaceName))) {
    return 'tailscale';
  }
  return isPrivate(address) ? 'private' : 'public';
}

const staysInside = (address: string) =>
  isLoopback(address) || isPrivate(address) || isLinkLocal(address);

/** Checks the addresses that will really be used, so DNS cannot change between check and use. */
const privateLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    const [first] = addresses;
    if (error) callback(error, '', 0);
    else if (!first || !addresses.every(({ address }) => staysInside(address))) {
      callback(new Error(`${hostname} is a public address, which needs https`), '', 0);
    } else if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};

/** Connection options for the manager. Throws if an unencrypted connection would leave the LAN. */
export function managerConnection(managerUrl: string, privateOnly: boolean) {
  if (!privateOnly) return {};
  const hostname = new URL(managerUrl).hostname.replace(/^\[|\]$/g, '');
  // Node skips the lookup function for literal addresses.
  if (isIP(hostname) !== 0 && !staysInside(hostname)) {
    throw new Error(`${hostname} is a public address, which needs https`);
  }
  return { lookup: privateLookup };
}

/** Downloads a file that the manager offered with a ticket. */
export function downloadFromManager(
  { managerUrl, privateOnly }: { readonly managerUrl: string; readonly privateOnly: boolean },
  ticket: string,
  signal: AbortSignal,
): Promise<AsyncIterable<Buffer>> {
  const url = new URL(`/agent/v1/files/${ticket}`, managerUrl);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      { signal, ...managerConnection(managerUrl, privateOnly) },
      (response) => {
        if (response.statusCode === 200) {
          resolve(response);
          return;
        }
        response.resume();
        const status = response.statusCode ?? 0;
        reject(new OperationError('failed', `The manager answered a download with ${status}`));
      },
    );
    outgoing.on('error', (error) => {
      reject(new OperationError('failed', `Could not download from the manager: ${error.message}`));
    });
    outgoing.end();
  });
}
