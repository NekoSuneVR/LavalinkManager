import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Labels = Record<string, string>;
interface Container {
  Id: string;
  Name: string;
  Labels: Labels;
  State: string;
  Image: string;
  body: Record<string, unknown>;
  ExitCode: number;
  RestartCount: number;
  /** A loopback address of its own, so that its Lavalink can really be asked. */
  address: string;
  /** What was copied into it, by path. */
  files: Map<string, ArchivedFile>;
  lavalink: Server | null;
}
interface Network {
  Id: string;
  Name: string;
  Labels: Labels;
  Options?: Record<string, string>;
  Subnet?: string | undefined;
}
export interface ArchivedFile {
  readonly content: Buffer;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
}
interface Image {
  Id: string;
  Architecture: string;
  /** For example `ghcr.io/a/b@sha256:...`. */
  reference: string;
}

const newId = () => randomBytes(32).toString('hex');

/** Reads an archive as Docker does, with the checksum of each header. */
export function readArchive(archive: Buffer): Map<string, ArchivedFile> {
  const files = new Map<string, ArchivedFile>();
  for (let at = 0; at + 512 <= archive.length && archive[at] !== 0;) {
    const header = archive.subarray(at, at + 512);
    const text = (from: number, to: number) =>
      header.subarray(from, to).toString().replace(/\0.*$/s, '').trim();
    const number = (from: number, to: number) => parseInt(text(from, to) || '0', 8);
    const blank = Buffer.from(header).fill(' ', 148, 156);
    const sum = blank.reduce((total, byte) => total + byte, 0);
    if (sum !== number(148, 156)) throw new Error('archive/tar: invalid tar header');
    const size = number(124, 136);
    files.set(`/${text(0, 100).replace(/\/$/, '')}`, {
      content: Buffer.from(archive.subarray(at + 512, at + 512 + size)),
      mode: number(100, 108),
      uid: number(108, 116),
      gid: number(116, 124),
    });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
export const digestOf = (text: string) =>
  `sha256:${createHash('sha256').update(text).digest('hex')}`;

export interface RecordedRequest {
  readonly method: string;
  /** Without the version. */
  readonly path: string;
  readonly query: Record<string, string>;
  readonly body: unknown;
}

/**
 * Behaves like the parts of Docker Engine that the agent uses, after the API 1.44 reference. It is
 * no proof that the agent works with a real engine: `pnpm remote agent` tests that.
 */
export class FakeDocker {
  readonly socketPath =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\lm-fake-docker-${randomUUID()}`
      : join(tmpdir(), `lm-${randomUUID().slice(0, 8)}.sock`);
  readonly requests: RecordedRequest[] = [];
  readonly containers: Container[] = [];
  readonly networks: Network[] = [{ Id: newId(), Name: 'bridge', Labels: {} }];
  readonly volumes: { Name: string; Labels: Labels }[] = [];
  readonly images: Image[] = [];
  version = { Version: '29.10.2', ApiVersion: '1.57', MinAPIVersion: '1.40', Os: 'linux' };
  architecture = 'amd64';
  /** Architecture of images that are downloaded. */
  imageArchitecture = 'amd64';
  /** Makes downloads wait, to test cancelling and lost connections. */
  holdDownloads = false;
  /** Answers the next start with this error. */
  startError: string | null = null;
  /** Containers of these images stop at once, as if Lavalink did not like its settings. */
  readonly brokenImages = new Set<string>();
  /** What Lavalink says about itself. */
  lavalinkVersion = '4.3.0';

  readonly #sockets = new Set<Socket>();
  readonly #server = createServer((request, response) => {
    this.#handle(request, response).catch((error: unknown) => {
      send(response, 500, { message: String(error) });
    });
  });

  async start(): Promise<this> {
    this.#server.on('connection', (socket) => {
      this.#sockets.add(socket);
      socket.on('close', () => this.#sockets.delete(socket));
    });
    await new Promise<void>((resolve) => {
      this.#server.listen(this.socketPath, resolve);
    });
    return this;
  }

  async stop(): Promise<void> {
    for (const container of this.containers) stopLavalink(container);
    for (const socket of this.#sockets) socket.destroy();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  get address(): string | AddressInfo | null {
    return this.#server.address();
  }

  addContainer(name: string, labels: Labels = {}, state = 'running'): Container {
    const part = () => 1 + Math.floor(Math.random() * 250);
    const container: Container = {
      Id: newId(),
      Name: name,
      Labels: labels,
      State: state,
      Image: 'example',
      body: {},
      ExitCode: 0,
      RestartCount: 0,
      address: `127.${part()}.${part()}.${part()}`,
      files: new Map(),
      lavalink: null,
    };
    this.containers.push(container);
    return container;
  }

  countOf(method: string, path: RegExp): number {
    return this.requests.filter((item) => item.method === method && path.test(item.path)).length;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://docker');
    const method = request.method ?? '';
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    const isArchive = request.headers['content-type'] === 'application/x-tar';
    const archive = Buffer.concat(chunks);
    const text = isArchive ? '' : archive.toString();

    if (url.pathname === '/version') {
      send(response, 200, {
        ...this.version,
        Arch: this.architecture,
        KernelVersion: '6.8.0-generic',
      });
      return;
    }
    const versioned = /^\/v(1\.\d+)(\/.*)$/.exec(url.pathname);
    if (!versioned) {
      send(response, 400, { message: 'The fake engine wants a version in every path' });
      return;
    }
    const [, version = '', path = ''] = versioned;
    const minor = (value: string) => Number(value.split('.')[1]);
    if (minor(version) > minor(this.version.ApiVersion)) {
      send(response, 400, { message: `client version ${version} is too new` });
      return;
    }
    const query = Object.fromEntries(url.searchParams);
    const body: unknown = text === '' ? null : JSON.parse(text);
    this.requests.push({ method, path, query, body });
    const target = isArchive && /^\/containers\/([a-f0-9]{64})\/archive$/.exec(path)?.[1];
    if (target) {
      const container = this.containers.find((item) => item.Id === target);
      if (!container || query.path !== '/' || method !== 'PUT') {
        send(response, 404, { message: 'No such container or path' });
        return;
      }
      for (const [name, file] of readArchive(archive)) container.files.set(name, file);
      response.writeHead(200).end();
      return;
    }
    await this.#route(method, path, query, (body ?? {}) as Record<string, never>, response);
  }

  async #route(
    method: string,
    path: string,
    query: Record<string, string>,
    body: Record<string, unknown>,
    response: ServerResponse,
  ): Promise<void> {
    const ok = (value: unknown, status = 200) => {
      send(response, status, value);
    };
    const missing = (what: string) => {
      send(response, 404, { message: `No such ${what}` });
    };
    const filters = query.filters
      ? ((JSON.parse(query.filters) as { label?: string[] }).label ?? [])
      : [];
    const matches = ({ Labels: labels }: { Labels: Labels }) =>
      filters.every((filter) => {
        const [key = '', value] = filter.split('=');
        return labels[key] === value;
      });

    if (method === 'GET' && path === '/info') {
      ok({
        Name: 'fake-host',
        OperatingSystem: 'Debian GNU/Linux 13 (trixie)',
        Driver: 'overlay2',
        Containers: this.containers.length,
        ContainersRunning: this.containers.filter((item) => item.State === 'running').length,
        SecurityOptions: ['name=apparmor', 'name=seccomp,profile=builtin'],
      });
      return;
    }

    if (path === '/containers/json') {
      const all = query.all === 'true';
      const shown = this.containers.filter((item) => matches(item) && (all || isRunning(item)));
      ok(
        shown.map((item) => ({
          Id: item.Id,
          Names: [`/${item.Name}`],
          Image: item.Image,
          State: item.State,
          Status: isRunning(item) ? 'Up 2 hours' : `Exited (${item.ExitCode}) 1 minute ago`,
          Labels: item.Labels,
          Ports: isRunning(item) ? publishedPorts(item.body) : [],
        })),
      );
      return;
    }
    if (method === 'POST' && path === '/containers/create') {
      const name = query.name ?? '';
      if (this.containers.some((item) => item.Name === name)) {
        send(response, 409, { message: `Conflict. The container name "/${name}" is in use` });
        return;
      }
      if (!this.images.some((image) => image.Id === body.Image)) {
        missing(`image: ${String(body.Image)}`);
        return;
      }
      const container = this.addContainer(name, body.Labels as Labels, 'created');
      container.Image = body.Image as string;
      container.body = body;
      ok({ Id: container.Id, Warnings: [] }, 201);
      return;
    }
    const [, containerId, containerAction] =
      /^\/containers\/([a-f0-9]{12,64})(?:\/(\w+))?$/.exec(path) ?? [];
    if (containerId !== undefined) {
      const container = this.containers.find((item) => item.Id.startsWith(containerId));
      if (!container) {
        missing(`container: ${containerId}`);
        return;
      }
      await this.#container(method, containerAction, container, response);
      return;
    }

    if (method === 'GET' && path === '/networks') {
      ok(this.networks.filter(matches).map(showNetwork));
      return;
    }
    if (method === 'POST' && path === '/networks/create') {
      const network = {
        Id: newId(),
        Name: body.Name as string,
        Labels: (body.Labels ?? {}) as Labels,
        Options: (body.Options ?? {}) as Record<string, string>,
        Subnet: (body.IPAM as { Config: { Subnet: string }[] } | undefined)?.Config[0]?.Subnet,
      };
      this.networks.push(network);
      ok({ Id: network.Id, Warning: '' }, 201);
      return;
    }
    const networkId = /^\/networks\/([a-f0-9]{64})$/.exec(path)?.[1];
    if (networkId !== undefined) {
      const index = this.networks.findIndex((item) => item.Id === networkId);
      const network = this.networks[index];
      if (!network) missing(`network ${networkId}`);
      else if (method === 'DELETE') {
        const used = this.containers.some((item) => networkOf(item) === network.Name);
        if (used) {
          send(response, 403, { message: `network ${network.Name} has active endpoints` });
          return;
        }
        this.networks.splice(index, 1);
        response.writeHead(204).end();
      } else ok(showNetwork(network));
      return;
    }

    if (method === 'GET' && path === '/volumes') {
      ok({
        Volumes: this.volumes.length > 0 ? this.volumes.map(showVolume) : null,
        Warnings: null,
      });
      return;
    }
    if (method === 'POST' && path === '/volumes/create') {
      const volume = { Name: body.Name as string, Labels: (body.Labels ?? {}) as Labels };
      this.volumes.push(volume);
      ok(showVolume(volume), 201);
      return;
    }
    const volumeName = /^\/volumes\/([\w.-]+)$/.exec(path)?.[1];
    if (volumeName !== undefined) {
      const index = this.volumes.findIndex((item) => item.Name === volumeName);
      const volume = this.volumes[index];
      if (!volume) missing(`volume: ${volumeName}`);
      else if (method === 'DELETE') {
        if (this.containers.some((item) => volumesOf(item).includes(volume.Name))) {
          send(response, 409, { message: 'remove: volume is in use' });
          return;
        }
        this.volumes.splice(index, 1);
        response.writeHead(204).end();
      } else ok(showVolume(volume));
      return;
    }

    if (method === 'POST' && path === '/images/create') {
      await this.#download(`${query.fromImage ?? ''}@${query.tag ?? ''}`, response);
      return;
    }
    const distribution = /^\/distribution\/(.+)\/json$/.exec(path)?.[1];
    if (distribution !== undefined) {
      ok({
        Descriptor: { digest: digestOf(distribution), size: 1609, mediaType: 'application/json' },
        Platforms: [
          { architecture: 'amd64', os: 'linux' },
          { architecture: 'arm64', os: 'linux' },
          // How registries list build records.
          { architecture: 'unknown', os: 'unknown' },
        ],
      });
      return;
    }
    const imageName = /^\/images\/(.+?)(\/json)?$/.exec(path)?.[1];
    if (imageName !== undefined) {
      const index = this.images.findIndex(
        (image) => image.Id === imageName || image.reference === imageName,
      );
      const image = this.images[index];
      if (!image) missing(`image: ${imageName}`);
      else if (method === 'DELETE') {
        if (this.containers.some((item) => item.Image === image.Id)) {
          send(response, 409, { message: 'conflict: unable to delete (image is being used)' });
          return;
        }
        this.images.splice(index, 1);
        ok([{ Deleted: image.Id }]);
      } else ok({ Id: image.Id, Architecture: image.Architecture, Os: 'linux', Size: 250_000_000 });
      return;
    }
    missing(`route in the fake engine: ${method} ${path}`);
  }

  async #container(
    method: string,
    action: string | undefined,
    container: Container,
    response: ServerResponse,
  ): Promise<void> {
    if (method === 'GET' && action === 'json') {
      const mode = networkOf(container);
      send(response, 200, {
        Id: container.Id,
        Name: `/${container.Name}`,
        Image: container.Image,
        RestartCount: container.RestartCount,
        State: {
          Status: container.State,
          ExitCode: container.ExitCode,
          OOMKilled: false,
          StartedAt: isRunning(container) ? new Date().toISOString() : '0001-01-01T00:00:00Z',
        },
        Config: { Labels: container.Labels },
        HostConfig: { NetworkMode: mode },
        // Without the top-level address, as in API 1.52 and newer.
        NetworkSettings: {
          Networks: {
            [mode]: {
              IPAddress: mode === 'host' || !isRunning(container) ? '' : container.address,
              GlobalIPv6Address: '',
            },
          },
        },
      });
      return;
    }
    if (method === 'DELETE' && action === undefined) {
      if (isRunning(container)) {
        send(response, 409, { message: 'cannot remove container: container is running' });
        return;
      }
      this.containers.splice(this.containers.indexOf(container), 1);
      response.writeHead(204).end();
      return;
    }
    if (method === 'POST' && action === 'start' && this.startError) {
      send(response, 500, { message: this.startError });
      this.startError = null;
      return;
    }
    const states: Record<string, string> = {
      start: 'running',
      restart: 'running',
      stop: 'exited',
      kill: 'exited',
    };
    const state = states[action ?? ''];
    if (method !== 'POST' || state === undefined) {
      send(response, 404, { message: 'page not found' });
      return;
    }
    if (action === 'kill' && !isRunning(container)) {
      send(response, 409, { message: 'container is not running' });
      return;
    }
    if (state === 'running') {
      const used = this.containers
        .filter((item) => item !== container && isRunning(item))
        .flatMap((item) => publishedPorts(item.body));
      const taken = publishedPorts(container.body).find((port) =>
        used.some((other) => other.PublicPort === port.PublicPort && other.IP === port.IP),
      );
      if (taken) {
        const where = `${taken.IP}:${taken.PublicPort}`;
        send(response, 500, { message: `Bind for ${where} failed: port is already allocated` });
        return;
      }
    }
    const unchanged = container.State === state && action !== 'restart';
    container.State = state;
    container.ExitCode = 0;
    if (!unchanged) stopLavalink(container);
    if (state === 'running' && !unchanged) {
      if (this.brokenImages.has(container.Image)) {
        container.State = 'exited';
        container.ExitCode = 1;
      } else await this.#startLavalink(container);
    }
    response.writeHead(unchanged ? 304 : 204).end();
  }

  /** Answers like Lavalink, with the port and password from the file that was copied. */
  async #startLavalink(container: Container): Promise<void> {
    const config = container.files.get('/opt/Lavalink/application.yml')?.content.toString();
    if (config === undefined) return;
    const read = (name: string) => new RegExp(`^ +${name}: "?([^"\\n]+)"?$`, 'm').exec(config)?.[1];
    const password = read('password');
    const host = networkOf(container) === 'host';
    const listed = read('address') ?? '0.0.0.0';
    const server = createServer((request, response) => {
      const json = (value: unknown) => {
        send(response, 200, value);
      };
      if (request.headers.authorization !== password) response.writeHead(401).end();
      else if (request.url === '/version') response.end(this.lavalinkVersion);
      else if (/^\/v[34]\/info$/.test(request.url ?? '')) {
        json({ sourceManagers: ['soundcloud', 'http'], plugins: [] });
      } else if (/^\/v[34]\/stats$/.test(request.url ?? '')) {
        json({
          players: 3,
          playingPlayers: 2,
          uptime: 61_000,
          memory: { used: 100_000_000, reservable: 600_000_000, free: 1, allocated: 1 },
          cpu: { cores: 4, systemLoad: 0.2, lavalinkLoad: 0.05 },
        });
      } else response.writeHead(404).end();
    });
    container.lavalink = server;
    await new Promise<void>((resolve, reject) => {
      server.on('error', reject);
      const address = host ? listed.replace('0.0.0.0', '127.0.0.1') : container.address;
      server.listen(Number(read('port')), address, resolve);
    });
  }

  async #download(reference: string, response: ServerResponse): Promise<void> {
    response.writeHead(200, { 'content-type': 'application/json' });
    const line = (value: object) => response.write(`${JSON.stringify(value)}\r\n`);
    line({ status: 'Pulling from example', id: 'latest' });
    line({ status: 'Downloading', progressDetail: { current: 50, total: 100 }, id: 'aaa' });
    while (this.holdDownloads && !response.destroyed) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (response.destroyed) return;
    if (reference.includes('broken')) {
      line({ errorDetail: { message: 'manifest unknown' }, error: 'manifest unknown' });
    } else {
      this.images.push({
        Id: digestOf(`image ${reference}`),
        Architecture: this.imageArchitecture,
        reference,
      });
      line({ status: 'Status: Downloaded newer image' });
    }
    response.end();
  }
}

const isRunning = (container: Container) => container.State === 'running';

function stopLavalink(container: Container): void {
  container.lavalink?.closeAllConnections();
  container.lavalink?.close();
  container.lavalink = null;
}

const hostConfigOf = ({ body }: Container) =>
  (body.HostConfig ?? {}) as { NetworkMode?: string; Mounts?: { Source: string }[] };
const networkOf = (container: Container) => hostConfigOf(container).NetworkMode ?? 'bridge';
const volumesOf = (container: Container) =>
  (hostConfigOf(container).Mounts ?? []).map(({ Source }) => Source);

function publishedPorts(body: Record<string, unknown>) {
  const { PortBindings: bindings = {} } = (body.HostConfig ?? {}) as {
    PortBindings?: Record<string, { HostIp: string; HostPort: string }[]>;
  };
  return Object.entries(bindings).flatMap(([port, hosts]) =>
    hosts.map(({ HostIp, HostPort }) => ({
      IP: HostIp,
      PrivatePort: parseInt(port, 10),
      PublicPort: Number(HostPort),
      Type: port.split('/')[1],
    })),
  );
}
const showNetwork = ({ Subnet = '172.17.0.0/16', ...network }: Network) => ({
  ...network,
  Driver: 'bridge',
  IPAM: { Driver: 'default', Config: [{ Subnet }] },
});
const showVolume = (volume: { Name: string; Labels: Labels }) => ({
  ...volume,
  // Docker writes null for a volume without labels.
  Labels: Object.keys(volume.Labels).length > 0 ? volume.Labels : null,
  Driver: 'local',
  Mountpoint: `/var/lib/docker/volumes/${volume.Name}/_data`,
});

function send(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
}
