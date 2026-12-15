import { Readable } from 'node:stream';

import {
  type ContainerSpec,
  type ContainerSummary,
  LABELS,
  type OperationInput,
  type OperationName,
  type OperationOutput,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import { tarArchive } from './archive.js';
import type { Docker } from './docker.js';
import {
  containerListSchema,
  containerSchema,
  createdSchema,
  distributionSchema,
  downloadSchema,
  imageSchema,
  type Labels,
  list,
  type ListedContainer,
  nameOf,
  networkSchema,
  volumeSchema,
} from './docker-answers.js';
import { OperationError } from './errors.js';
import { checkLavalink } from './lavalink.js';
import { findPortUser, readUsedPorts } from './ports.js';
import { readAddresses } from './report.js';
import type { JsonFile } from './storage.js';

export const downloadedImagesSchema = z.array(z.string());

export interface OperationContext {
  readonly docker: Docker;
  /** Only resources that this manager created may be touched. */
  readonly managerId: string;
  readonly operationId: string;
  readonly extraLabels: Readonly<Record<string, string>>;
  /** Images that this agent downloaded, and may therefore delete again. */
  readonly images: JsonFile<typeof downloadedImagesSchema>;
  /** Opens a file that the manager offers. */
  readonly download: (ticket: string, signal: AbortSignal) => Promise<AsyncIterable<Buffer>>;
  readonly signal: AbortSignal;
  readonly progress: (percent: number, message: string) => void;
  readonly sendReport: () => Promise<void>;
}

type Handlers = {
  readonly [N in OperationName]: (
    input: OperationInput<N>,
    context: OperationContext,
  ) => Promise<OperationOutput<N>>;
};

// Ownership --------------------------------------------------------------------------------------

const isOurs = (labels: Labels, managerId: string) =>
  labels[LABELS.managed] === 'true' && labels[LABELS.manager] === managerId;

function assertOurs(labels: Labels, managerId: string, what: string): void {
  if (!isOurs(labels, managerId)) {
    throw new OperationError('not_managed', `This ${what} does not belong to this manager`);
  }
}

const ownLabels = ({ managerId, operationId, extraLabels }: OperationContext) => ({
  ...extraLabels,
  [LABELS.managed]: 'true',
  [LABELS.manager]: managerId,
  [LABELS.operation]: operationId,
});

/** Every change starts here. An ID always means the same thing, so the answer stays true. */
async function ownContainer(id: string, { docker, managerId, signal }: OperationContext) {
  const container = await docker.get(containerSchema, `/containers/${id}/json`, { signal });
  assertOurs(container.Config.Labels, managerId, 'container');
  return container;
}

async function ownNetwork(id: string, { docker, managerId, signal }: OperationContext) {
  const network = await docker.get(networkSchema, `/networks/${id}`, { signal });
  assertOurs(network.Labels, managerId, 'network');
  return network;
}

async function ownVolume(name: string, { docker, managerId, signal }: OperationContext) {
  const volume = await docker.get(volumeSchema, `/volumes/${name}`, { signal });
  assertOurs(volume.Labels, managerId, 'volume');
  return volume;
}

/** Null if it does not exist. */
async function unlessMissing<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof OperationError && error.code === 'not_found') return null;
    throw error;
  }
}

/** Finds what an earlier, interrupted run of the same operation already created. */
const byOperation = ({ operationId, managerId }: OperationContext) =>
  JSON.stringify({
    label: [`${LABELS.operation}=${operationId}`, `${LABELS.manager}=${managerId}`],
  });

// Helpers ----------------------------------------------------------------------------------------

const toSummary = (item: ListedContainer, managerId: string): ContainerSummary => ({
  id: item.Id,
  name: nameOf(item),
  image: item.Image,
  state: item.State,
  status: item.Status,
  managed: isOurs(item.Labels, managerId),
  instanceId: item.Labels[LABELS.instance] ?? null,
  ports: item.Ports.map((port) => ({
    containerPort: port.PrivatePort,
    protocol: port.Type,
    hostAddress: port.IP ?? null,
    hostPort: port.PublicPort ?? null,
  })),
});

const withoutTag = (reference: string) => reference.replace(/:\w[\w.-]*$/, '');

async function download(
  repository: string,
  digest: string,
  { docker, signal, progress }: OperationContext,
): Promise<void> {
  const layers = new Map<string, { current: number; total: number }>();
  const sum = (key: 'current' | 'total') =>
    [...layers.values()].reduce((result, layer) => result + layer[key], 0);
  const megabytes = (bytes: number) => Math.round(bytes / 1024 / 1024);
  let reportedAt = 0;

  const query = { fromImage: repository, tag: digest };
  for await (const line of docker.lines('/images/create', { query, signal })) {
    const { id, status, error, progressDetail } = downloadSchema.parse(line);
    // Docker has already answered "200 OK" by now, so a problem arrives as a line.
    if (error) throw new OperationError('failed', error);
    if (!id || status !== 'Downloading' || !progressDetail?.total) continue;
    layers.set(id, { current: progressDetail.current ?? 0, total: progressDetail.total });
    if (Date.now() - reportedAt < 1000) continue;
    reportedAt = Date.now();
    progress(
      Math.min(99, (100 * sum('current')) / sum('total')),
      `Downloaded ${megabytes(sum('current'))} of ${megabytes(sum('total'))} MB`,
    );
  }
}

/** The same user as in the images of Lavalink itself. */
const JAR_USER = '322:322';
const SERVER_FOLDER = '/opt/Lavalink';

/** The body for `POST /containers/create`. */
export function containerBody(
  spec: ContainerSpec,
  networkName: string | null,
  labels: Record<string, string>,
) {
  const ports: Record<string, { HostIp: string; HostPort: string }[]> = {};
  for (const { containerPort, protocol, hostAddress, hostPort } of spec.ports) {
    (ports[`${containerPort}/${protocol}`] ??= []).push({
      HostIp: hostAddress,
      HostPort: String(hostPort),
    });
  }
  const { network } = spec;
  return {
    Image: spec.imageId,
    Env: Object.entries(spec.env).map(([name, value]) => `${name}=${value}`),
    Labels: { ...spec.labels, ...labels, [LABELS.instance]: spec.instanceId },
    ...(spec.runJar
      ? {
          User: JAR_USER,
          WorkingDir: SERVER_FOLDER,
          Entrypoint: ['java', '-jar', `${SERVER_FOLDER}/Lavalink.jar`],
          Cmd: [],
        }
      : {}),
    ExposedPorts: Object.fromEntries(Object.keys(ports).map((port) => [port, {}])),
    StopTimeout: spec.stopTimeoutSeconds,
    HostConfig: {
      PortBindings: ports,
      Mounts: spec.volumes.map(({ name, path, readOnly }) => ({
        Type: 'volume',
        Source: name,
        Target: path,
        ReadOnly: readOnly,
      })),
      NetworkMode: spec.hostNetwork ? 'host' : (networkName ?? 'bridge'),
      ...(spec.dns.length > 0 ? { Dns: spec.dns } : {}),
      RestartPolicy: { Name: spec.restart },
      Memory: spec.memoryBytes,
      NanoCpus: Math.round(spec.cpus * 1e9),
      PidsLimit: spec.maxProcesses,
      // Fixed here, and not part of the request, so that nobody can turn them off.
      Privileged: false,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
    },
    ...(network && networkName
      ? {
          NetworkingConfig: {
            EndpointsConfig: {
              [networkName]: {
                Aliases: network.aliases,
                IPAMConfig: {
                  ...(network.ipv4 ? { IPv4Address: network.ipv4 } : {}),
                  ...(network.ipv6 ? { IPv6Address: network.ipv6 } : {}),
                },
              },
            },
          },
        }
      : {}),
  };
}

const stopping = (action: 'stop' | 'restart') =>
  async function run(
    { id, timeoutSeconds }: { readonly id: string; readonly timeoutSeconds: number },
    context: OperationContext,
  ): Promise<null> {
    await ownContainer(id, context);
    await context.docker.run('POST', `/containers/${id}/${action}`, {
      query: { t: String(timeoutSeconds) },
      signal: context.signal,
      timeoutMs: (timeoutSeconds + 30) * 1000,
    });
    return null;
  };

// Operations -------------------------------------------------------------------------------------

export const handlers: Handlers = {
  async 'host.report'(_input, { sendReport }) {
    await sendReport();
    return null;
  },

  async 'resources.list'(_input, { docker, managerId, signal }) {
    const [containers, networks, { Volumes: volumes }] = await Promise.all([
      docker.get(containerListSchema, '/containers/json', { query: { all: 'true' }, signal }),
      docker.get(list(networkSchema), '/networks', { signal }),
      docker.get(z.object({ Volumes: list(volumeSchema) }), '/volumes', { signal }),
    ]);
    return {
      containers: containers.slice(0, 2000).map((item) => toSummary(item, managerId)),
      networks: networks.slice(0, 2000).map((network) => ({
        id: network.Id,
        name: network.Name,
        driver: network.Driver,
        subnets: network.IPAM.Config.flatMap(({ Subnet }) => (Subnet ? [Subnet] : [])),
        managed: isOurs(network.Labels, managerId),
      })),
      volumes: volumes.slice(0, 5000).map((volume) => ({
        name: volume.Name,
        driver: volume.Driver,
        managed: isOurs(volume.Labels, managerId),
      })),
    };
  },

  async 'image.resolve'({ reference }, { docker, signal }) {
    const path = `/distribution/${reference}/json`;
    const answer = await docker.get(distributionSchema, path, { signal });
    const linux = answer.Platforms.filter(({ os }) => os === 'linux');
    return {
      digest: answer.Descriptor.digest,
      architectures: [...new Set(linux.map(({ architecture }) => architecture))],
    };
  },

  async 'image.pull'({ reference, digest }, context) {
    const { docker, images, signal } = context;
    const repository = withoutTag(reference);
    const inspect = () =>
      docker.get(imageSchema, `/images/${repository}@${digest}/json`, { signal });
    const present = await unlessMissing(inspect());
    if (!present) await download(repository, digest, context);
    const image = present ?? (await inspect());
    if (!present) {
      // Only images that were not here before. Others may belong to something else.
      const known = (await images.read()) ?? [];
      await images.write([...new Set([...known, image.Id])]);
    }
    const { architecture } = await docker.engine();
    if (image.Architecture !== architecture) {
      throw new OperationError(
        'failed',
        `This image is for ${image.Architecture}, but the host needs ${architecture}`,
      );
    }
    return { imageId: image.Id, architecture: image.Architecture, sizeBytes: image.Size };
  },

  async 'image.remove'({ imageId }, { docker, images, signal }) {
    const known = (await images.read()) ?? [];
    if (!known.includes(imageId)) {
      throw new OperationError('not_managed', 'This image was not downloaded by this manager');
    }
    // Without `force`, Docker refuses while a container uses it.
    await unlessMissing(docker.run('DELETE', `/images/${imageId}`, { signal }));
    await images.write(known.filter((id) => id !== imageId));
    return null;
  },

  async 'container.create'(spec, context) {
    const { docker, signal } = context;
    if (spec.hostNetwork && (spec.network !== null || spec.ports.length > 0)) {
      throw new OperationError('invalid', 'The network of the host has no mapped ports');
    }
    const [earlier] = await docker.get(containerListSchema, '/containers/json', {
      query: { all: 'true', filters: byOperation(context) },
      signal,
    });
    if (earlier) return { id: earlier.Id };

    const network = spec.network && (await ownNetwork(spec.network.id, context));
    for (const { name } of spec.volumes) await ownVolume(name, context);
    const created = await docker.post(createdSchema, '/containers/create', {
      query: { name: spec.name },
      body: containerBody(spec, network?.Name ?? null, ownLabels(context)),
      signal,
    });
    return { id: created.Id };
  },

  async 'container.inspect'({ id }, context) {
    const container = await ownContainer(id, context);
    const { State: state } = container;
    return {
      id: container.Id,
      name: container.Name.replace(/^\//, ''),
      imageId: container.Image,
      instanceId: container.Config.Labels[LABELS.instance] ?? null,
      state: state.Status,
      exitCode: state.ExitCode,
      outOfMemory: state.OOMKilled,
      restartCount: container.RestartCount,
      // Docker writes the year 1 for "never".
      startedAt: state.StartedAt.startsWith('0001') ? null : state.StartedAt,
      networks: Object.entries(container.NetworkSettings.Networks).map(([name, network]) => ({
        name,
        ipv4: network.IPAddress,
        ipv6: network.GlobalIPv6Address,
      })),
    };
  },

  async 'container.start'({ id }, context) {
    await ownContainer(id, context);
    await context.docker.run('POST', `/containers/${id}/start`, { signal: context.signal });
    return null;
  },
  'container.stop': stopping('stop'),
  'container.restart': stopping('restart'),
  async 'container.kill'({ id }, context) {
    await ownContainer(id, context);
    await context.docker.run('POST', `/containers/${id}/kill`, { signal: context.signal });
    return null;
  },
  async 'container.remove'({ id }, context) {
    // Already gone is what was asked for, for example when an interrupted run is repeated.
    if (!(await unlessMissing(ownContainer(id, context)))) return null;
    const { docker, signal } = context;
    await unlessMissing(docker.run('DELETE', `/containers/${id}`, { signal }));
    return null;
  },

  async 'container.write'({ id, owner, folders, files }, context) {
    const { docker, signal, download } = context;
    const { State: state } = await ownContainer(id, context);
    // A running server may have the files open, or could start with half of them.
    if (state.Status !== 'created') {
      throw new OperationError('conflict', 'Files can only be written before the first start');
    }
    const archive = tarArchive(
      folders,
      files.map((file) => {
        if ('content' in file) {
          const content = Buffer.from(file.content);
          const open = () => Promise.resolve(Readable.from([content]));
          return { path: file.path, size: content.length, open };
        }
        const { path, size, sha256, ticket } = file;
        return { path, size, sha256, open: () => download(ticket, signal) };
      }),
      owner,
    );
    await docker.run('PUT', `/containers/${id}/archive`, {
      query: { path: '/' },
      archive,
      signal,
      timeoutMs: Infinity,
    });
    return null;
  },

  async 'lavalink.check'({ id, hostAddress, port, api, password }, context) {
    const container = await ownContainer(id, context);
    if (container.HostConfig.NetworkMode !== 'host') {
      const networks = Object.values(container.NetworkSettings.Networks);
      const addresses = networks.flatMap((item) => [item.IPAddress, item.GlobalIPv6Address]);
      return checkLavalink(addresses.filter(Boolean), port, api, password);
    }
    // Every address here belongs to this host, so that nobody can make it ask other servers.
    const loopback = hostAddress?.includes(':') ? '::1' : '127.0.0.1';
    const own = readAddresses().some(({ address }) => address === hostAddress);
    return checkLavalink([own && hostAddress ? hostAddress : loopback], port, api, password);
  },

  async 'network.create'({ name, subnet, gateway, ipv6, outboundIpv4 }, context) {
    const { docker, signal } = context;
    const [earlier] = await docker.get(list(networkSchema), '/networks', {
      query: { filters: byOperation(context) },
      signal,
    });
    if (earlier) return { id: earlier.Id };
    // Docker allows two networks with one name, and then the name no longer says which is meant.
    const all = await docker.get(list(networkSchema), '/networks', { signal });
    if (all.some((network) => network.Name === name)) {
      throw new OperationError('conflict', `There is already a network with the name ${name}`);
    }
    const config = subnet && { Subnet: subnet, ...(gateway ? { Gateway: gateway } : {}) };
    const created = await docker.post(createdSchema, '/networks/create', {
      body: {
        Name: name,
        Driver: 'bridge',
        EnableIPv6: ipv6,
        // Docker then uses this address as the source, instead of the one the system would choose.
        Options: outboundIpv4 ? { 'com.docker.network.host_ipv4': outboundIpv4 } : {},
        Labels: ownLabels(context),
        ...(config ? { IPAM: { Config: [config] } } : {}),
      },
      signal,
    });
    return { id: created.Id };
  },
  async 'network.remove'({ id }, context) {
    if (!(await unlessMissing(ownNetwork(id, context)))) return null;
    const { docker, signal } = context;
    await unlessMissing(docker.run('DELETE', `/networks/${id}`, { signal }));
    return null;
  },

  async 'volume.create'({ name }, context) {
    const { docker, managerId, operationId, signal } = context;
    // Docker would answer with the existing volume, even if it belongs to something else.
    const existing = await unlessMissing(docker.get(volumeSchema, `/volumes/${name}`, { signal }));
    if (existing) {
      const ours = isOurs(existing.Labels, managerId);
      if (ours && existing.Labels[LABELS.operation] === operationId) return null;
      throw new OperationError('conflict', `There is already a volume with the name ${name}`);
    }
    await docker.post(volumeSchema, '/volumes/create', {
      body: { Name: name, Driver: 'local', Labels: ownLabels(context) },
      signal,
    });
    return null;
  },
  async 'volume.remove'({ name }, context) {
    if (!(await unlessMissing(ownVolume(name, context)))) return null;
    const { docker, signal } = context;
    await unlessMissing(docker.run('DELETE', `/volumes/${name}`, { signal }));
    return null;
  },

  async 'port.check'(wanted, { docker, signal }) {
    const used = await readUsedPorts(docker, signal);
    if (!used) throw new OperationError('failed', 'The ports in use cannot be read on this host');
    const user = findPortUser(used, wanted);
    return { available: !user, container: user?.container ?? null };
  },
};
