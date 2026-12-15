import { isDeepStrictEqual } from 'node:util';

import { randomToken } from '@lavalink-manager/crypto';
import { type Db, newId, type Row } from '@lavalink-manager/db';
import {
  type Binding,
  type ChangedPart,
  type CreateInstance,
  type Group,
  type Host,
  type Instance,
  type InstanceCheck,
  type InstanceRun,
  type InstanceSettings,
  exposureOf,
  isExposed,
  resourceWarnings,
  type Software,
  softwareSchema,
  type updateInstanceSchema,
  type UsedBinding,
} from '@lavalink-manager/shared';
import type { z } from 'zod';

import { ApiError, badRequest, conflict, isUniqueViolation, notFound } from '../errors.js';
import type { Events } from '../events.js';
import type { Access } from './access.js';
import type { Catalogue } from './catalogue.js';
import { type HostNetworks, type PlannedPorts } from './host-networks.js';
import type { Hosts } from './hosts.js';
import type { Secrets } from './secrets.js';
import type { Versions } from './versions.js';

/** What a container was made from. Compared with the present settings to see what changed. */
export interface Snapshot {
  readonly software: Software;
  readonly settings: InstanceSettings;
  readonly bindings: UsedBinding[];
  readonly passwordsAt: number;
}

/** The program in the container. */
export interface RunSource {
  readonly image: string;
  readonly digest: string;
  /** User in the image, if known. */
  readonly owner: { readonly uid: number; readonly gid: number } | null;
  readonly server: 'v4' | 'v3' | null;
  /** Set when the image has only Java, and this file is the server. */
  readonly jar: { readonly name: string; readonly sha256: string; readonly size: number } | null;
}

export const instanceResource = (id: string): string => `instance:${id}`;

/** Where Lavalink listens, as seen from inside its network. */
export const portOf = ({ settings, bindings }: Snapshot): number =>
  (settings.network.mode === 'host' ? bindings[0]?.port : undefined) ?? settings.serverPort;

/** Docker calls processors `amd64` or `arm`, and images can add a variant, such as `arm/v7`. */
export const fitsHost = (architectures: readonly string[], host: string): boolean =>
  architectures.some((name) => name === host || name.startsWith(`${host}/`));

const newPassword = () => randomToken();

/** The instances themselves: what they should be, and what is known about them. */
export class Instances {
  /** States that dashboards know about. */
  readonly #announced = new Map<string, Instance['state']>();

  constructor(
    private readonly db: Db,
    private readonly catalogue: Catalogue,
    private readonly hosts: Hosts,
    private readonly networks: HostNetworks,
    private readonly versions: Versions,
    private readonly secrets: Secrets,
    private readonly access: Access,
    private readonly events: Events,
  ) {}

  // Reading --------------------------------------------------------------------------------------

  async row(id: string, db: Db = this.db): Promise<Row<'instances'>> {
    const row = await db
      .selectFrom('instances')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound('Instance');
    return row;
  }

  async software(id: string, db: Db = this.db): Promise<Software> {
    const row = await this.row(id, db);
    const platforms = await db
      .selectFrom('instance_platforms')
      .select('platform_id')
      .where('instance_id', '=', id)
      .orderBy('position')
      .execute();
    return toSoftware(
      row,
      platforms.map((platform) => platform.platform_id),
    );
  }

  /** What its next container would be made from. */
  async snapshot(id: string, db: Db = this.db): Promise<Snapshot> {
    const row = await this.row(id, db);
    const settings = JSON.parse(row.settings) as InstanceSettings;
    const ports = await db
      .selectFrom('port_allocations')
      .selectAll()
      .where('instance_id', '=', id)
      .orderBy('position')
      .execute();
    return {
      software: await this.software(id, db),
      settings,
      bindings: ports.map((port) => toUsed(port, settings)),
      passwordsAt: row.passwords_at,
    };
  }

  /** The choices that people made, with the ports that were found for them. */
  async bindings(id: string, db: Db = this.db): Promise<Binding[]> {
    const ports = await db
      .selectFrom('port_allocations')
      .selectAll()
      .where('instance_id', '=', id)
      .orderBy('position')
      .execute();
    return ports.map(({ address, port, container_port: containerPort, protocol }) => ({
      address,
      port,
      containerPort,
      protocol,
    }));
  }

  async get(id: string, db: Db = this.db): Promise<Instance> {
    const [instance] = await this.list(db, id);
    if (!instance) throw notFound('Instance');
    return instance;
  }

  async list(db: Db = this.db, id?: string): Promise<Instance[]> {
    let query = db
      .selectFrom('instances')
      .leftJoin('instance_groups', 'instance_groups.id', 'instances.group_id')
      .leftJoin('deployments', 'deployments.id', 'instances.deployment_id')
      .selectAll('instances')
      .select([
        'instance_groups.name as group_name',
        'deployments.container_id',
        'deployments.container_name',
        'deployments.release_version',
        'deployments.release_channel',
        'deployments.run',
        'deployments.settings as deployed_settings',
        'deployments.verified',
        'deployments.created_at as deployed_at',
      ]);
    if (id !== undefined) query = query.where('instances.id', '=', id);
    const rows = await query.orderBy('instances.name').execute();
    if (rows.length === 0) return [];

    const hosts = await this.hosts.list(db);
    const ids = rows.map((row) => row.id);
    const platforms = await db
      .selectFrom('instance_platforms')
      .selectAll()
      .where('instance_id', 'in', ids)
      .orderBy('position')
      .execute();
    const tags = await db
      .selectFrom('instance_tags')
      .selectAll()
      .where('instance_id', 'in', ids)
      .orderBy('tag')
      .execute();
    const ports = await db
      .selectFrom('port_allocations')
      .selectAll()
      .where('instance_id', 'in', ids)
      .orderBy('position')
      .execute();
    const jobs = await this.#jobsOf(db, ids);

    return rows.map((row): Instance => {
      const own = <T extends { instance_id: string | null }>(items: readonly T[]) =>
        items.filter((item) => item.instance_id === row.id);
      const settings = JSON.parse(row.settings) as InstanceSettings;
      const host = hosts.find((item) => item.id === row.host_id);
      const software = toSoftware(
        row,
        own(platforms).map((item) => item.platform_id),
      );
      const bindings = own(ports).map((port) => toUsed(port, settings));
      const run = row.run === null ? null : (JSON.parse(row.run) as RunSource);
      const used =
        row.deployed_settings === null ? null : (JSON.parse(row.deployed_settings) as Snapshot);
      const { active, last } = jobs(row.id);
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        host: {
          id: row.host_id,
          name: host?.name ?? '',
          online: host?.state === 'online',
        },
        group:
          row.group_id !== null && row.group_name !== null
            ? { id: row.group_id, name: row.group_name }
            : null,
        tags: own(tags).map(({ tag }) => tag),
        maintenance: row.maintenance,
        state: stateOf(row, host),
        software,
        settings,
        hasProxyPassword: row.proxy_secret_id !== null,
        bindings,
        deployed:
          used && run
            ? {
                version: row.release_version ?? '',
                channel: row.release_channel ?? 'stable',
                server: run.server,
                source: run.jar
                  ? `${run.jar.name} (sha256:${run.jar.sha256})`
                  : `${run.image}@${run.digest}`,
                containerName: row.container_name ?? '',
                at: row.deployed_at ?? 0,
                verified: row.verified === 1,
                bindings: used.bindings,
              }
            : null,
        pending: used
          ? changes({ software, settings, bindings, passwordsAt: row.passwords_at }, used)
          : [],
        activity: active
          ? {
              jobId: active.id,
              type: active.type,
              progress: active.progress,
              message: active.message,
            }
          : null,
        problem:
          last?.state === 'failed'
            ? { message: last.error ?? 'Unknown problem', at: last.finished_at ?? 0 }
            : null,
        revision: row.revision,
        createdAt: row.created_at,
      };
    });
  }

  async #jobsOf(db: Db, ids: readonly string[]) {
    const rows = await db
      .selectFrom('jobs')
      .select(['id', 'type', 'state', 'resource', 'progress', 'message', 'error', 'finished_at'])
      .where('resource', 'in', ids.map(instanceResource))
      .orderBy('id', 'desc')
      .execute();
    return (id: string) => {
      const own = rows.filter((job) => job.resource === instanceResource(id));
      return {
        active: own.find((job) => job.state === 'running') ?? own.find((j) => j.state === 'queued'),
        last: own.find((job) => job.state === 'failed' || job.state === 'succeeded'),
      };
    };
  }

  // Checking -------------------------------------------------------------------------------------

  /** Everything that can be said before a container is made. Changes nothing. */
  async check(hostId: string, instanceId: string | null, run: InstanceRun): Promise<InstanceCheck> {
    const { db } = this;
    const host = await this.hosts.get(hostId);
    const ports = await this.networks.plan(db, host, instanceId, run.bindings, run.settings);
    const resolved = await this.versions.resolve(run.software);
    const network = run.settings.network;
    const problems = [
      ...resolved.problems,
      ...ports.problems,
      ...(await this.networks.networkProblems(db, hostId, instanceId, network)),
    ];
    const others = await db
      .selectFrom('instances')
      .select(['id', 'settings'])
      .where('host_id', '=', hostId)
      .execute();
    const warnings = [
      ...resolved.warnings,
      ...resourceWarnings(
        run.settings,
        host.report,
        others
          .filter((item) => item.id !== instanceId)
          .map((item) => JSON.parse(item.settings) as InstanceSettings),
      ),
    ];
    for (const item of resolved.compatibility) {
      if (item.status === 'unsupported' || item.status === 'warning') {
        warnings.push(`${item.platformName}: ${item.summary}`);
      }
    }

    const architecture = host.report?.architecture;
    const { image } = resolved;
    if (host.report === null) {
      warnings.push('The agent of this host never connected, so nothing about it can be checked.');
    } else if (image && image.architectures.length > 0 && architecture !== undefined) {
      if (!fitsHost(image.architectures, architecture)) {
        problems.push(
          `This image is for ${image.architectures.join(', ')}, but the host has ${architecture}.`,
        );
      }
    }
    if (host.report?.usedPorts === null) {
      warnings.push(
        'The host cannot tell which ports other programs use, so a conflict shows only at the start.',
      );
    }
    if (network.mode === 'host') {
      warnings.push(
        'In the network of the host, Lavalink and its plugins can reach every service that listens only on the host itself.',
      );
    }
    if (run.bindings.length === 0) {
      warnings.push('Without a port, only containers in the same Docker network can connect.');
    }
    return {
      problems,
      warnings,
      version: resolved.release?.version ?? null,
      bindings: ports.bindings,
      exposed: ports.bindings.some((binding) => isExposed(binding.address)),
    };
  }

  /** Stops what cannot work, and public access that nobody agreed to. */
  async #assertPossible(
    trx: Db,
    hostId: string,
    instanceId: string | null,
    run: InstanceRun,
    confirmed: boolean,
    /** Addresses that were public before do not need another confirmation. */
    agreed: readonly string[] = [],
  ): Promise<PlannedPorts> {
    const host = await this.hosts.get(hostId, trx);
    const ports = await this.networks.plan(trx, host, instanceId, run.bindings, run.settings);
    // A version can still appear later, so only these stop it from being saved.
    const problems = [
      ...ports.problems,
      ...(await this.networks.networkProblems(trx, hostId, instanceId, run.settings.network)),
    ];
    if (problems.length > 0) throw conflict('not_possible', problems.join(' '));
    const exposed = ports.bindings
      .filter(({ address }) => isExposed(address) && !agreed.includes(address))
      .map(({ address }) => address);
    if (exposed.length > 0 && !confirmed) {
      throw new ApiError(
        409,
        'confirm_exposure',
        `People on the internet may be able to connect through ${exposed.join(', ')}. Confirm that you want this.`,
        { addresses: exposed },
      );
    }
    return ports;
  }

  // Changing -------------------------------------------------------------------------------------

  async create(trx: Db, input: CreateInstance): Promise<string> {
    await this.networks.lock(trx, input.hostId);
    const ports = await this.#assertPossible(trx, input.hostId, null, input, input.confirmExposure);
    const id = newId();
    const passwordId = await this.secrets.create(
      trx,
      `instance ${id} password`,
      'instance',
      input.password ?? newPassword(),
    );
    const proxyId =
      input.proxyPassword === null || input.settings.proxy === null
        ? null
        : await this.secrets.create(trx, `instance ${id} proxy`, 'instance', input.proxyPassword);
    try {
      await trx
        .insertInto('instances')
        .values({
          id,
          host_id: input.hostId,
          name: input.name,
          ...(await this.#columns(trx, input.software)),
          created_at: Date.now(),
          description: input.description,
          group_id: await this.#group(trx, input.groupId),
          maintenance: null,
          settings: JSON.stringify(input.settings),
          password_secret_id: passwordId,
          proxy_secret_id: proxyId,
          passwords_at: Date.now(),
          deployment_id: null,
        })
        .execute();
    } catch (error) {
      throw nameTaken(error);
    }
    await this.#savePlatforms(trx, id, input.software.platformIds);
    await this.#saveTags(trx, id, input.tags);
    await this.#saveVolumes(trx, id, input.name, input.settings.storage);
    await this.networks.saveBindings(trx, input.hostId, id, input.bindings, ports.bindings);
    return id;
  }

  /** Details for people. The container does not notice. */
  async update(trx: Db, id: string, input: z.output<typeof updateInstanceSchema>): Promise<void> {
    const { name, description, groupId, tags, maintenance } = input;
    const values = {
      ...(name === undefined ? {} : { name }),
      ...(description === undefined ? {} : { description }),
      ...(groupId === undefined ? {} : { group_id: await this.#group(trx, groupId) }),
      ...(maintenance === undefined ? {} : { maintenance }),
    };
    if (Object.keys(values).length > 0) {
      try {
        await trx.updateTable('instances').set(values).where('id', '=', id).execute();
      } catch (error) {
        throw nameTaken(error);
      }
    }
    if (tags !== undefined) {
      await trx.deleteFrom('instance_tags').where('instance_id', '=', id).execute();
      await this.#saveTags(trx, id, tags);
    }
  }

  /** Saves settings. They are used when the next container is made. */
  async change(
    trx: Db,
    id: string,
    input: InstanceRun & {
      readonly revision: number;
      readonly confirmExposure: boolean;
      readonly proxyPassword?: string | null | undefined;
    },
  ): Promise<void> {
    const before = await this.row(id, trx);
    await this.networks.lock(trx, before.host_id);
    if (before.revision !== input.revision) {
      throw conflict(
        'stale',
        'Somebody changed these settings in the meantime. Load the page again to see them.',
      );
    }
    const agreed = (await this.bindings(id, trx)).map(({ address }) => address);
    const ports = await this.#assertPossible(
      trx,
      before.host_id,
      id,
      input,
      input.confirmExposure,
      agreed,
    );

    const proxyBefore = (JSON.parse(before.settings) as InstanceSettings).proxy;
    const { proxy } = input.settings;
    const isMoved = proxy?.host !== proxyBefore?.host || proxy?.port !== proxyBefore?.port;
    if (proxy && isMoved && before.proxy_secret_id !== null && input.proxyPassword === undefined) {
      // Otherwise the stored password could be sent to a server of somebody's choice.
      throw badRequest('proxy_password_needed', 'Enter the password of the new proxy');
    }
    let proxyId = before.proxy_secret_id;
    let passwordsAt = before.passwords_at;
    const proxyPassword = input.settings.proxy === null ? null : input.proxyPassword;
    if (proxyPassword === null && proxyId !== null) {
      await trx
        .updateTable('instances')
        .set({ proxy_secret_id: null })
        .where('id', '=', id)
        .execute();
      await this.secrets.remove(trx, proxyId);
      proxyId = null;
      passwordsAt = Date.now();
    } else if (proxyPassword != null) {
      if (proxyId === null) {
        const name = `instance ${id} proxy`;
        proxyId = await this.secrets.create(trx, name, 'instance', proxyPassword);
      } else await this.secrets.replace(trx, proxyId, proxyPassword);
      passwordsAt = Date.now();
    }

    await trx
      .updateTable('instances')
      .set({
        ...(await this.#columns(trx, input.software)),
        settings: JSON.stringify(input.settings),
        proxy_secret_id: proxyId,
        passwords_at: passwordsAt,
        revision: before.revision + 1,
      })
      .where('id', '=', id)
      .execute();
    await trx.deleteFrom('instance_platforms').where('instance_id', '=', id).execute();
    await this.#savePlatforms(trx, id, input.software.platformIds);
    await this.#saveVolumes(trx, id, before.name, input.settings.storage);
    await this.networks.saveBindings(trx, before.host_id, id, input.bindings, ports.bindings);
  }

  async readPassword(id: string): Promise<string> {
    const { password_secret_id: secretId } = await this.row(id);
    if (secretId === null) throw notFound('Password');
    return this.secrets.read(secretId);
  }

  async readProxyPassword(id: string): Promise<string | null> {
    const { proxy_secret_id: secretId } = await this.row(id);
    return secretId === null ? null : this.secrets.read(secretId);
  }

  async changePassword(trx: Db, id: string, password?: string): Promise<void> {
    const { password_secret_id: secretId } = await this.row(id, trx);
    if (secretId === null) throw notFound('Password');
    await this.secrets.replace(trx, secretId, password ?? newPassword());
    await trx
      .updateTable('instances')
      .set({ passwords_at: Date.now() })
      .where('id', '=', id)
      .execute();
  }

  /** Forgets it. Its containers have to be gone already, or are out of reach. */
  async delete(id: string, andThen?: (trx: Db) => Promise<void>): Promise<void> {
    const hostId = await this.db.transaction().execute(async (trx) => {
      await this.access.lockRoles(trx);
      const row = await this.row(id, trx);
      await trx
        .deleteFrom('role_assignments')
        .where('scope', '=', 'instance')
        .where('scope_id', '=', id)
        .execute();
      await trx.deleteFrom('instances').where('id', '=', id).execute();
      for (const secretId of [row.password_secret_id, row.proxy_secret_id]) {
        if (secretId !== null) await this.secrets.remove(trx, secretId);
      }
      await andThen?.(trx);
      return row.host_id;
    });
    this.#announced.delete(id);
    // First, so that people who could only see this instance still hear about it.
    this.events.emit('instance', { id, hostId });
    this.events.emit('accessChanged');
  }

  resource = instanceResource;
  /** The instance that a job is about, if any. */
  idFrom = (resource: string | null): string | null =>
    resource?.startsWith('instance:') ? resource.slice('instance:'.length) : null;

  /** Refuses a second job while one is waiting or running. The lock of the jobs is the real one. */
  async assertIdle(id: string): Promise<void> {
    const active = await this.db
      .selectFrom('jobs')
      .select('id')
      .where('resource', '=', instanceResource(id))
      .where('state', 'in', ['queued', 'running'])
      .executeTakeFirst();
    if (active) throw conflict('busy', 'Something is already being done with this instance');
  }

  /** Tells open dashboards to look again. */
  async announce(id: string): Promise<void> {
    const row = await this.db
      .selectFrom('instances')
      .select('host_id')
      .where('id', '=', id)
      .executeTakeFirst();
    if (row) this.events.emit('instance', { id, hostId: row.host_id });
  }

  /** After a report, or when the connection changed: announces those that are different now. */
  async announceHost(hostId: string): Promise<void> {
    for (const { id, host, state } of await this.list()) {
      if (host.id !== hostId || this.#announced.get(id) === state) continue;
      this.#announced.set(id, state);
      this.events.emit('instance', { id, hostId });
    }
  }

  async #columns(trx: Db, { distributionId, variant, version, platformIds }: Software) {
    const adapter = await this.catalogue.adapter(distributionId, trx);
    if (variant !== null && !adapter.imageVariants.some(({ id }) => id === variant)) {
      throw badRequest('unknown_variant', `${adapter.displayName} has no variant of this kind`);
    }
    const platforms = await this.catalogue.platformAdapters(trx);
    if (!platformIds.every((id) => platforms.some((platform) => platform.id === id))) {
      throw notFound('Platform');
    }
    return {
      distribution_id: distributionId,
      variant,
      channel: version.mode === 'channel' ? version.channel : null,
      pinned_version: version.mode === 'pinned' ? version.version : null,
      pinned_digest: version.mode === 'pinned' ? version.digest : null,
    };
  }

  async #savePlatforms(trx: Db, id: string, platformIds: readonly string[]): Promise<void> {
    await trx
      .insertInto('instance_platforms')
      .values(
        platformIds.map((platformId, position) => ({
          instance_id: id,
          platform_id: platformId,
          position,
        })),
      )
      .execute();
  }

  async #saveTags(trx: Db, id: string, tags: readonly string[]): Promise<void> {
    if (tags.length === 0) return;
    await trx
      .insertInto('instance_tags')
      .values(tags.map((tag) => ({ instance_id: id, tag })))
      .execute();
  }

  /** A folder that is no longer listed keeps its volume, so its data is there when it returns. */
  async #saveVolumes(trx: Db, id: string, name: string, paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      const volume = `lavalink-${slug(name)}-${randomSuffix()}`;
      await trx
        .insertInto('instance_volumes')
        .values({ name: volume, instance_id: id, path })
        .onConflict((c) => c.columns(['instance_id', 'path']).doNothing())
        .execute();
    }
  }

  async #group(trx: Db, id: string | null): Promise<string | null> {
    if (id === null) return null;
    const found = await trx
      .selectFrom('instance_groups')
      .select('id')
      .where('id', '=', id)
      .executeTakeFirst();
    if (!found) throw notFound('Group');
    return id;
  }

  // Groups ---------------------------------------------------------------------------------------

  async groups(db: Db = this.db): Promise<Group[]> {
    const rows = await db
      .selectFrom('instance_groups')
      .leftJoin('instances', 'instances.group_id', 'instance_groups.id')
      .select([
        'instance_groups.id',
        'instance_groups.name',
        (eb) => eb.fn.count('instances.id').as('count'),
      ])
      .groupBy(['instance_groups.id', 'instance_groups.name'])
      .orderBy('instance_groups.name')
      .execute();
    return rows.map(({ id, name, count }) => ({ id, name, instanceCount: Number(count) }));
  }

  /** Creates it if `id` is null. Returns the name that it had before. */
  async saveGroup(trx: Db, id: string | null, name: string): Promise<{ id: string; was: string }> {
    try {
      if (id === null) {
        const created = newId();
        await trx
          .insertInto('instance_groups')
          .values({ id: created, name, created_at: Date.now() })
          .execute();
        return { id: created, was: name };
      }
      const was = await this.#groupName(trx, id);
      await trx.updateTable('instance_groups').set({ name }).where('id', '=', id).execute();
      return { id, was };
    } catch (error) {
      throw isUniqueViolation(error)
        ? conflict('name_taken', 'There is already a group with this name')
        : error;
    }
  }

  /** Its instances stay, without a group. */
  async deleteGroup(trx: Db, id: string): Promise<string> {
    const name = await this.#groupName(trx, id);
    await trx.deleteFrom('instance_groups').where('id', '=', id).execute();
    return name;
  }

  async #groupName(trx: Db, id: string): Promise<string> {
    const row = await trx
      .selectFrom('instance_groups')
      .select('name')
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound('Group');
    return row.name;
  }
}

/** Part of a name on the host. Names of instances can have letters that Docker does not allow. */
export function slug(name: string): string {
  const plain = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return plain === '' ? 'node' : plain;
}
/** The end of a new ID is random. Its start is the time, and would be alike. */
export const randomSuffix = (): string => newId().slice(-8);

const toSoftware = (row: Row<'instances'>, platformIds: readonly string[]): Software =>
  softwareSchema.parse({
    distributionId: row.distribution_id,
    platformIds,
    variant: row.variant,
    version:
      row.channel === null
        ? { mode: 'pinned', version: row.pinned_version, digest: row.pinned_digest }
        : { mode: 'channel', channel: row.channel },
  });

function toUsed(row: Row<'port_allocations'>, settings: InstanceSettings): UsedBinding {
  const onHost = settings.network.mode === 'host';
  return {
    address: row.address,
    port: row.port,
    containerPort: onHost ? row.port : (row.container_port ?? settings.serverPort),
    protocol: row.protocol,
    exposure: exposureOf(row.address),
  };
}

function stateOf(
  row: Row<'instances'> & { readonly container_id: string | null },
  host: Host | undefined,
): Instance['state'] {
  if (row.deployment_id === null || row.container_id === null) return 'new';
  const containers = host?.report?.containers;
  if (host?.state !== 'online' || !containers) return 'unknown';
  const container = containers.find((item) => item.id === row.container_id);
  if (!container) return 'missing';
  if (container.state === 'running') return 'running';
  if (container.state === 'restarting') return 'restarting';
  return row.should_run === 1 ? 'failed' : 'stopped';
}

/** What a new container would change. */
function changes(wanted: Snapshot, used: Snapshot): ChangedPart[] {
  const part = ({ software, settings, bindings, passwordsAt }: Snapshot) => ({
    // Platforms are only information about it, so they need no new container.
    version: [software.distributionId, software.variant, software.version],
    resources: [
      settings.memoryMb,
      settings.cpus,
      settings.maxProcesses,
      settings.restart,
      settings.stopTimeoutSeconds,
    ],
    java: [settings.heapMb, settings.jvmOptions, settings.env],
    network: [settings.network, settings.serverPort, settings.proxy, settings.labels, bindings],
    storage: settings.storage,
    passwords: passwordsAt,
  });
  const [a, b] = [part(wanted), part(used)];
  return (Object.keys(a) as ChangedPart[]).filter((key) => !isDeepStrictEqual(a[key], b[key]));
}

const nameTaken = (error: unknown): unknown =>
  isUniqueViolation(error)
    ? conflict('name_taken', 'There is already an instance with this name')
    : error;
