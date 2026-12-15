import { hostname } from 'node:os';

import { addressesOverlap, normaliseAddress, type UsedPort } from '@lavalink-manager/shared';

import type { Docker } from './docker.js';
import {
  containerListSchema,
  type ListedContainer,
  nameOf,
  networkModeSchema,
} from './docker-answers.js';
import { OperationError } from './errors.js';
import { readIfPresent } from './storage.js';

type PortAddress = Omit<UsedPort, 'container'>;

/** Linux writes each group of 32 bits with its bytes reversed, on every processor we support. */
function parseAddress(hex: string): string {
  const bytes = (hex.match(/.{8}/g) ?? []).flatMap((group) =>
    (group.match(/../g) ?? []).reverse().map((byte) => parseInt(byte, 16)),
  );
  if (bytes.length === 4) return bytes.join('.');
  // An IPv4 address on an IPv6 socket.
  const mapped = bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff;
  if (mapped && bytes[11] === 0xff) return bytes.slice(12).join('.');
  const groups = Array.from({ length: 8 }, (_, index) =>
    (((bytes[index * 2] ?? 0) << 8) | (bytes[index * 2 + 1] ?? 0)).toString(16),
  );
  // The URL parser writes IPv6 addresses in their short standard form.
  return new URL(`http://[${groups.join(':')}]`).hostname.slice(1, -1);
}

/** Reads a table such as `/proc/net/tcp`. Keeps TCP ports that listen, and bound UDP ports. */
export function parseSocketTable(table: string, protocol: 'tcp' | 'udp'): UsedPort[] {
  const wanted = protocol === 'tcp' ? '0A' : '07';
  return table
    .split('\n')
    .slice(1)
    .flatMap((line) => {
      const [, local, , state] = line.trim().split(/\s+/);
      const [address, port] = local?.split(':') ?? [];
      if (state !== wanted || !address || !port || /^0+$/.test(port)) return [];
      return [
        { protocol, address: parseAddress(address), port: parseInt(port, 16), container: null },
      ];
    });
}

/**
 * True if the agent has a network of its own, and so sees its own addresses and ports instead of
 * those of the host. Docker names such a container after its ID.
 */
export async function isIsolated(docker: Docker): Promise<boolean> {
  const name = hostname();
  if (!/^[a-f0-9]{12}$/.test(name)) return false;
  try {
    const own = await docker.get(networkModeSchema, `/containers/${name}/json`);
    return own.HostConfig.NetworkMode !== 'host';
  } catch (error) {
    if (error instanceof OperationError && error.code === 'not_found') return false;
    throw error;
  }
}

/** Docker can forward a port without any program listening on it, so both sources are needed. */
export function mergePorts(
  sockets: readonly UsedPort[],
  containers: readonly ListedContainer[],
): UsedPort[] {
  const keyOf = ({ protocol, address, port }: PortAddress) => `${protocol} ${address} ${port}`;
  const ports = new Map(sockets.map((port) => [keyOf(port), port]));
  for (const container of containers) {
    for (const { IP: address, PublicPort: port, Type: protocol } of container.Ports) {
      if (!address || !port || (protocol !== 'tcp' && protocol !== 'udp')) continue;
      const used: UsedPort = {
        protocol,
        address: normaliseAddress(address),
        port,
        container: nameOf(container),
      };
      ports.set(keyOf(used), used);
    }
  }
  return [...ports.values()]
    .sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol))
    .slice(0, 5000);
}

/** Null where it cannot be known, because Docker alone does not know about other programs. */
export async function readUsedPorts(
  docker: Docker,
  signal?: AbortSignal,
): Promise<UsedPort[] | null> {
  const names = ['tcp', 'tcp6', 'udp', 'udp6'] as const;
  const tables = await Promise.all(names.map((name) => readIfPresent(`/proc/net/${name}`)));
  // IPv6 can be turned off, but every Linux system has the first table.
  if (tables[0] === null || (await isIsolated(docker))) return null;
  const sockets = names.flatMap((name, index) =>
    parseSocketTable(tables[index] ?? '', name.startsWith('tcp') ? 'tcp' : 'udp'),
  );
  const options = signal ? { signal } : {};
  return mergePorts(sockets, await docker.get(containerListSchema, '/containers/json', options));
}

/** Finds what would stop someone from using a port. */
export function findPortUser(used: readonly UsedPort[], wanted: PortAddress): UsedPort | undefined {
  return used.find(
    (item) =>
      item.port === wanted.port &&
      item.protocol === wanted.protocol &&
      addressesOverlap(item.address, wanted.address),
  );
}
