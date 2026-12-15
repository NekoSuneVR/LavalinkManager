import { type Db, flag, newId, type Row } from '@lavalink-manager/db';
import {
  addressesOverlap,
  type Binding,
  DEFAULT_SERVER_PORT,
  exposureOf,
  type Host,
  type HostNetwork,
  inSubnet,
  type InstanceSettings,
  type ManagedNetwork,
  normaliseAddress,
  type portRangeSchema,
  type saveAddressSchema,
  type SaveNetwork,
  type saveReservationSchema,
  socketText,
  type UsedBinding,
} from '@lavalink-manager/shared';
import type { z } from 'zod';

import { badRequest, conflict, isUniqueViolation, notFound } from '../errors.js';
import type { Agents } from './agents.js';
import { serialise } from './settings.js';

export interface PlannedPorts {
  readonly bindings: UsedBinding[];
  readonly problems: string[];
}
type Occupied = Pick<UsedBinding, 'address' | 'port' | 'protocol'> & { readonly by: string };

/** Containers without this right cannot use the lower ports, and ours have none. */
const LOWEST_PORT_ON_HOST = 1024;

const isClash = (a: Omit<Occupied, 'by'>, b: Omit<Occupied, 'by'>) =>
  a.port === b.port && a.protocol === b.protocol && addressesOverlap(a.address, b.address);

/** Addresses, ports and Docker networks of each host. */
export class HostNetworks {
  constructor(
    private readonly db: Db,
    private readonly agents: Agents,
  ) {}

  // Ports ----------------------------------------------------------------------------------------

  /** Call in a transaction that takes or frees ports, so that two people cannot take the same. */
  lock = (trx: Db, hostId: string): Promise<void> => serialise(trx, `ports:${hostId}`);

  /** What is taken already, apart from the instance itself. */
  async #occupied(db: Db, host: Host, instanceId: string | null): Promise<Occupied[]> {
    const rows = await db
      .selectFrom('port_allocations')
      .leftJoin('instances', 'instances.id', 'port_allocations.instance_id')
      .select(['address', 'port', 'protocol', 'instance_id', 'instances.name', 'note'])
      .where('port_allocations.host_id', '=', host.id)
      .execute();
    const allocated = rows
      .filter((row) => instanceId === null || row.instance_id !== instanceId)
      .map(({ address, port, protocol, name, note }) => ({
        address,
        port,
        protocol,
        by: name ? `the instance ${name}` : note ? `a reservation (${note})` : 'a reservation',
      }));

    const own = (host.report?.containers ?? [])
      .filter((item) => instanceId !== null && item.instanceId === instanceId)
      .map((item) => item.name);
    // In the network of the host, a port cannot be traced back to its container.
    const deployed = instanceId === null ? [] : await this.#deployedPorts(db, instanceId);
    const inUse = (host.report?.usedPorts ?? [])
      .filter(
        (item) =>
          (item.container === null || !own.includes(item.container)) &&
          !(item.container === null && deployed.some((port) => isClash(port, item))),
      )
      .map(({ container, ...item }) => ({
        ...item,
        by: container ? `the container ${container}` : 'another program on the host',
      }));
    return [...allocated, ...inUse];
  }

  async #deployedPorts(db: Db, instanceId: string): Promise<UsedBinding[]> {
    const row = await db
      .selectFrom('instances')
      .innerJoin('deployments', 'deployments.id', 'instances.deployment_id')
      .select('deployments.settings')
      .where('instances.id', '=', instanceId)
      .executeTakeFirst();
    return row ? (JSON.parse(row.settings) as { bindings: UsedBinding[] }).bindings : [];
  }

  /** Chooses free ports where none is given, and finds everything that is in the way. */
  async plan(
    db: Db,
    host: Host,
    instanceId: string | null,
    wanted: readonly Binding[],
    settings: InstanceSettings,
  ): Promise<PlannedPorts> {
    const problems: string[] = [];
    const bindings: UsedBinding[] = [];
    const onHost = settings.network.mode === 'host';
    if (onHost) {
      const [only, ...more] = wanted;
      const isPlain = only?.protocol === 'tcp' && only.containerPort === null;
      if (!isPlain || more.length > 0) {
        problems.push(
          'In the network of the host, Lavalink listens on exactly one address and port, and Docker maps no others.',
        );
        return { bindings, problems };
      }
    }
    const occupied = await this.#occupied(db, host, instanceId);
    const range = await this.range(host.id, db);
    const known = host.report?.addresses ?? [];

    for (const { address, port: chosen, containerPort, protocol } of wanted) {
      const exposure = exposureOf(address);
      if (
        (exposure === 'private' || exposure === 'public') &&
        known.length > 0 &&
        !known.some((item) => normaliseAddress(item.address) === address)
      ) {
        problems.push(`The host has no address ${address}.`);
      }
      const clashes = (port: number) =>
        [...occupied, ...bindings.map((item) => ({ ...item, by: 'this instance itself' }))].find(
          (item) => isClash(item, { address, port, protocol }),
        );
      let port = chosen;
      if (port === null) {
        for (let next = range.from; next <= range.to && port === null; next += 1) {
          if (!clashes(next)) port = next;
        }
        if (port === null) {
          problems.push(`No port between ${range.from} and ${range.to} is free on ${address}.`);
          continue;
        }
      }
      const clash = clashes(port);
      if (clash) problems.push(`${socketText(address, port)} is used by ${clash.by}.`);
      if (onHost && port < LOWEST_PORT_ON_HOST) {
        problems.push(
          `In the network of the host, Lavalink cannot use ports below ${LOWEST_PORT_ON_HOST}.`,
        );
      }
      bindings.push({
        address,
        port,
        containerPort: onHost ? port : (containerPort ?? settings.serverPort),
        protocol,
        exposure,
      });
    }
    return { bindings, problems };
  }

  /** Saves the ports of an instance. `wanted` has the same order as `planned`. */
  async saveBindings(
    trx: Db,
    hostId: string,
    instanceId: string,
    wanted: readonly Binding[],
    planned: readonly UsedBinding[],
  ): Promise<void> {
    await trx.deleteFrom('port_allocations').where('instance_id', '=', instanceId).execute();
    if (planned.length === 0) return;
    await trx
      .insertInto('port_allocations')
      .values(
        planned.map(({ address, port, protocol }, position) => ({
          id: newId(),
          host_id: hostId,
          instance_id: instanceId,
          position,
          address,
          port,
          protocol,
          container_port: wanted[position]?.containerPort ?? null,
          note: '',
        })),
      )
      .execute();
  }

  async range(hostId: string, db: Db = this.db): Promise<{ from: number; to: number }> {
    const row = await db
      .selectFrom('hosts')
      .select(['port_from', 'port_to'])
      .where('id', '=', hostId)
      .executeTakeFirst();
    return {
      from: row?.port_from ?? DEFAULT_SERVER_PORT,
      to: row?.port_to ?? DEFAULT_SERVER_PORT + 99,
    };
  }

  async setRange(trx: Db, hostId: string, range: z.output<typeof portRangeSchema>): Promise<void> {
    await trx
      .updateTable('hosts')
      .set({ port_from: range.from, port_to: range.to })
      .where('id', '=', hostId)
      .execute();
  }

  async reserve(
    trx: Db,
    hostId: string,
    input: z.output<typeof saveReservationSchema>,
  ): Promise<string> {
    await this.lock(trx, hostId);
    const rows = await trx
      .selectFrom('port_allocations')
      .select(['address', 'port', 'protocol'])
      .where('host_id', '=', hostId)
      .execute();
    // A program may use the port already. That can be the very reason to reserve it.
    if (rows.some((row) => isClash(row, input))) {
      throw conflict(
        'port_in_use',
        `${socketText(input.address, input.port)} is already reserved or used by an instance`,
      );
    }
    const id = newId();
    await trx
      .insertInto('port_allocations')
      .values({
        id,
        host_id: hostId,
        instance_id: null,
        position: 0,
        container_port: null,
        ...input,
      })
      .execute();
    return id;
  }

  async dropReservation(trx: Db, hostId: string, id: string): Promise<Row<'port_allocations'>> {
    const row = await trx
      .deleteFrom('port_allocations')
      .where('id', '=', id)
      .where('host_id', '=', hostId)
      .where('instance_id', 'is', null)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw notFound('Reservation');
    return row;
  }

  // Addresses ------------------------------------------------------------------------------------

  async addAddress(
    trx: Db,
    hostId: string,
    input: z.output<typeof saveAddressSchema>,
  ): Promise<void> {
    try {
      await trx
        .insertInto('host_addresses')
        .values({
          id: newId(),
          host_id: hostId,
          address: normaliseAddress(input.address),
          kind: input.kind,
          note: input.note,
        })
        .execute();
    } catch (error) {
      throw isUniqueViolation(error)
        ? conflict('address_taken', 'This address is already in the list')
        : error;
    }
  }

  async removeAddress(trx: Db, hostId: string, id: string): Promise<Row<'host_addresses'>> {
    const row = await trx
      .deleteFrom('host_addresses')
      .where('id', '=', id)
      .where('host_id', '=', hostId)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw notFound('Address');
    return row;
  }

  manualAddresses = (hostId: string, db: Db = this.db): Promise<Row<'host_addresses'>[]> =>
    db
      .selectFrom('host_addresses')
      .selectAll()
      .where('host_id', '=', hostId)
      .orderBy('kind')
      .orderBy('address')
      .execute();

  /** `maySee` hides the names of instances that belong to others. */
  async describe(host: Host, maySee: (instanceId: string) => boolean): Promise<HostNetwork> {
    const manual = await this.manualAddresses(host.id);
    const rows = await this.db
      .selectFrom('port_allocations')
      .leftJoin('instances', 'instances.id', 'port_allocations.instance_id')
      .selectAll('port_allocations')
      .select('instances.name as instance_name')
      .where('port_allocations.host_id', '=', host.id)
      .orderBy('port')
      .orderBy('address')
      .execute();
    const found = host.report?.addresses ?? [];
    const seen = host.agent?.remoteAddress;
    return {
      addresses: [
        ...manual.map(({ id, address, kind, note }) => ({ id, address, kind, detail: note })),
        ...found.map((item) => ({
          id: null,
          address: item.address,
          kind: item.kind,
          detail: item.interface,
        })),
        ...(seen && !found.some((item) => item.address === seen)
          ? [{ id: null, address: seen, kind: 'seen' as const, detail: '' }]
          : []),
      ],
      range: await this.range(host.id),
      allocations: rows.map((row) => ({
        id: row.id,
        address: row.address,
        port: row.port,
        protocol: row.protocol,
        instance:
          row.instance_id !== null && row.instance_name !== null && maySee(row.instance_id)
            ? { id: row.instance_id, name: row.instance_name }
            : null,
        reserved: row.instance_id === null,
        note: row.note,
      })),
      usedPorts: host.report?.usedPorts ?? null,
      reportedAt: host.reportedAt,
    };
  }

  // Docker networks ------------------------------------------------------------------------------

  async networks(
    hostId: string,
    maySee: (instanceId: string) => boolean = () => true,
    db: Db = this.db,
  ): Promise<ManagedNetwork[]> {
    const rows = await db
      .selectFrom('networks')
      .selectAll()
      .where('host_id', '=', hostId)
      .orderBy('name')
      .execute();
    const users = await this.#networkUsers(hostId, db);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      subnet: row.subnet,
      gateway: row.gateway,
      ipv6: row.ipv6 === 1,
      outboundIpv4: row.outbound_ipv4,
      instances: users
        .filter((item) => item.networkIds.includes(row.id) && maySee(item.id))
        .map(({ id, name }) => ({ id, name })),
      createdAt: row.created_at,
    }));
  }

  /** Counts what is set, and what still runs. */
  async #networkUsers(hostId: string, db: Db) {
    const rows = await db
      .selectFrom('instances')
      .leftJoin('deployments', 'deployments.id', 'instances.deployment_id')
      .select([
        'instances.id',
        'instances.name',
        'instances.settings',
        'deployments.settings as used',
      ])
      .where('instances.host_id', '=', hostId)
      .execute();
    return rows.map(({ id, name, settings, used }) => {
      const wanted = JSON.parse(settings) as InstanceSettings;
      const running = used === null ? null : (JSON.parse(used) as { settings: InstanceSettings });
      const networks = [wanted.network, running?.settings.network];
      return {
        id,
        name,
        wanted: wanted.network,
        networkIds: networks.flatMap((network) => network?.networkId ?? []),
      };
    });
  }

  async network(hostId: string, id: string, db: Db = this.db): Promise<Row<'networks'>> {
    const row = await db
      .selectFrom('networks')
      .selectAll()
      .where('id', '=', id)
      .where('host_id', '=', hostId)
      .executeTakeFirst();
    if (!row) throw notFound('Network');
    return row;
  }

  /** Checks a fixed address. Docker itself would only refuse it when the container starts. */
  async networkProblems(
    db: Db,
    hostId: string,
    instanceId: string | null,
    { mode, networkId, ipv4, ipv6 }: InstanceSettings['network'],
  ): Promise<string[]> {
    if (mode !== 'custom' || networkId === null) return [];
    const row = await db
      .selectFrom('networks')
      .selectAll()
      .where('id', '=', networkId)
      .where('host_id', '=', hostId)
      .executeTakeFirst();
    if (!row) return ['The chosen network is not on this host.'];
    const problems: string[] = [];
    const users = await this.#networkUsers(hostId, db);
    for (const address of [ipv4, ipv6]) {
      if (address === null) continue;
      if (row.subnet === null || !inSubnet(address, row.subnet)) {
        problems.push(
          row.subnet === null
            ? `A fixed address needs a network with an address range, and ${row.name} has none.`
            : `${address} is not inside ${row.subnet}, the range of ${row.name}.`,
        );
        continue;
      }
      if (address === row.gateway) problems.push(`${address} is the gateway of ${row.name}.`);
      const other = users.find(
        (item) =>
          item.id !== instanceId &&
          item.wanted.networkId === networkId &&
          [item.wanted.ipv4, item.wanted.ipv6].includes(address),
      );
      if (other) problems.push(`${address} belongs to the instance ${other.name}.`);
    }
    return problems;
  }

  /** Records it first, so that a network is never left on a host without anybody knowing. */
  async prepareNetwork(trx: Db, host: Host, input: SaveNetwork): Promise<string> {
    const known = host.report?.addresses ?? [];
    if (
      input.outboundIpv4 !== null &&
      known.length > 0 &&
      !known.some((item) => item.address === input.outboundIpv4)
    ) {
      throw badRequest('unknown_address', `The host has no address ${input.outboundIpv4}`);
    }
    const id = newId();
    try {
      await trx
        .insertInto('networks')
        .values({
          id,
          host_id: host.id,
          name: input.name,
          docker_id: null,
          subnet: input.subnet,
          gateway: input.gateway,
          ipv6: flag(input.ipv6),
          outbound_ipv4: input.outboundIpv4,
          created_at: Date.now(),
        })
        .execute();
    } catch (error) {
      throw isUniqueViolation(error)
        ? conflict('name_taken', 'There is already a network with this name on the host')
        : error;
    }
    return id;
  }

  async createNetwork(hostId: string, id: string): Promise<void> {
    const row = await this.network(hostId, id);
    try {
      const { id: dockerId } = await this.agents.run(
        hostId,
        'network.create',
        {
          name: row.name,
          subnet: row.subnet,
          gateway: row.gateway,
          ipv6: row.ipv6 === 1,
          outboundIpv4: row.outbound_ipv4,
        },
        { operationId: `network-${id}` },
      );
      await this.db
        .updateTable('networks')
        .set({ docker_id: dockerId })
        .where('id', '=', id)
        .execute();
    } catch (error) {
      await this.db.deleteFrom('networks').where('id', '=', id).execute();
      throw error;
    }
  }

  async removeNetwork(hostId: string, id: string): Promise<void> {
    const row = await this.network(hostId, id);
    const user = (await this.#networkUsers(hostId, this.db)).find((item) =>
      item.networkIds.includes(id),
    );
    if (user) throw conflict('in_use', `The instance ${user.name} uses this network`);
    if (row.docker_id !== null) {
      await this.agents.run(hostId, 'network.remove', { id: row.docker_id });
    }
    await this.db.deleteFrom('networks').where('id', '=', id).execute();
  }
}
