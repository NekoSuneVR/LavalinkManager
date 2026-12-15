import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deflateRawSync } from 'node:zlib';

import type { UpstreamOptions } from '../src/services/upstream.js';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const INDEX = 'application/vnd.oci.image.index.v1+json';
const MANIFEST = 'application/vnd.oci.image.manifest.v1+json';

export interface FakeImage {
  readonly architectures?: readonly string[];
  readonly env?: readonly string[];
  readonly revision?: string;
  readonly created?: string;
  /** Publish one manifest without a list, as old images do. */
  readonly single?: boolean;
}

/** Behaves like the GitHub releases API and like a registry that wants anonymous tokens. */
export class FakeUpstream {
  readonly requests: string[] = [];
  /** By repository. */
  readonly releases = new Map<string, Record<string, unknown>[]>();
  /** Digest by `image:tag`. */
  readonly tags = new Map<string, string>();
  readonly #content = new Map<string, { type: string; body: string }>();
  /** Answers with this instead, for example to act as if a limit was reached. */
  override: ((request: IncomingMessage, response: ServerResponse) => boolean) | null = null;
  #server: Server | null = null;
  #url = '';

  async start(): Promise<this> {
    this.#server = createServer((request, response) => {
      this.requests.push(`${request.method ?? ''} ${request.url ?? ''}`);
      if (this.override?.(request, response)) return;
      this.#answer(request, response);
    });
    const server = this.#server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    this.#url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.#server?.close(resolve));
  }

  get options(): UpstreamOptions {
    return {
      githubApi: `${this.#url}/github`,
      registries: { 'ghcr.io': this.#url },
      allowedPrivateHosts: [new URL(this.#url).host],
    };
  }

  /** Forgets earlier requests, and returns those that `action` makes. */
  async during(action: () => Promise<unknown>): Promise<string[]> {
    this.requests.length = 0;
    await action();
    return [...this.requests];
  }

  release(repository: string, tag: string, overrides: Record<string, unknown> = {}): void {
    const page = `https://github.com/${repository}/releases`;
    const list = this.releases.get(repository) ?? [];
    list.unshift({
      tag_name: tag,
      draft: false,
      prerelease: false,
      published_at: '2025-01-01T00:00:00Z',
      body: `Notes of ${tag}`,
      html_url: `${page}/tag/${tag}`,
      assets: [
        {
          name: 'Lavalink.jar',
          size: 1000,
          digest: `sha256:${sha256(tag)}`,
          browser_download_url: `${page}/download/${tag}/Lavalink.jar`,
        },
      ],
      ...overrides,
    });
    this.releases.set(repository, list);
  }

  #store(type: string, value: unknown): string {
    const body = JSON.stringify(value);
    const digest = `sha256:${sha256(body)}`;
    this.#content.set(digest, { type, body });
    return digest;
  }

  image(name: string, tag: string, image: FakeImage = {}): string {
    const { architectures = ['amd64', 'arm64'], env = ['JAVA_VERSION=jdk-17.0.1+1'] } = image;
    const manifests = architectures.map((architecture) => {
      const config = this.#store('application/vnd.oci.image.config.v1+json', {
        architecture,
        created: image.created ?? '2025-01-01T01:00:00Z',
        config: {
          Env: env,
          Labels: image.revision ? { 'org.opencontainers.image.revision': image.revision } : null,
        },
        // Different content for each tag, as with real images.
        tag,
      });
      const digest = this.#store(MANIFEST, { config: { digest: config } });
      const [cpu, variant] = architecture.split('/');
      return { digest, platform: { os: 'linux', architecture: cpu, variant } };
    });
    const attestation = {
      digest: manifests[0]?.digest,
      platform: { os: 'unknown', architecture: 'unknown' },
    };
    const digest = image.single
      ? (manifests[0]?.digest ?? '')
      : this.#store(INDEX, { manifests: [...manifests, attestation] });
    this.tags.set(`${name}:${tag}`, digest);
    return digest;
  }

  #answer(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? '/', this.#url);
    const send = (status: number, body = '', headers: Record<string, string> = {}) => {
      response.writeHead(status, headers).end(request.method === 'HEAD' ? undefined : body);
    };

    const repository = /^\/github\/repos\/([^/]+\/[^/]+)\/releases$/.exec(url.pathname)?.[1];
    if (repository !== undefined) {
      const all = this.releases.get(repository);
      if (!all) {
        send(404, '{"message":"Not Found"}');
        return;
      }
      const size = Number(url.searchParams.get('per_page'));
      const start = (Number(url.searchParams.get('page')) - 1) * size;
      const body = JSON.stringify(all.slice(start, start + size));
      const etag = `"${sha256(body)}"`;
      if (request.headers['if-none-match'] === etag) send(304);
      else send(200, body, { etag });
      return;
    }

    if (url.pathname === '/token') {
      send(200, JSON.stringify({ token: url.searchParams.get('scope') }));
      return;
    }
    const match = /^\/v2\/(.+)\/(manifests|blobs|tags)\/([^/]+)$/.exec(url.pathname);
    if (!match) {
      send(404);
      return;
    }
    const [, image = '', kind, reference = ''] = match;
    if (request.headers.authorization !== `Bearer repository:${image}:pull`) {
      send(401, '', {
        'www-authenticate': `Bearer realm="${this.#url}/token",service="fake",scope="x"`,
      });
      return;
    }
    if (kind === 'tags') {
      const tags = [...this.tags.keys()]
        .filter((key) => key.startsWith(`${image}:`))
        .map((key) => key.slice(image.length + 1));
      // Two pages, so that following the link is tested.
      const half = Math.ceil(tags.length / 2);
      if (url.searchParams.has('last')) send(200, JSON.stringify({ tags: tags.slice(half) }));
      else {
        send(200, JSON.stringify({ tags: tags.slice(0, half) }), {
          link: `</v2/${image}/tags/list?last=x&n=1000>; rel="next"`,
        });
      }
      return;
    }
    const digest = reference.startsWith('sha256:')
      ? reference
      : this.tags.get(`${image}:${reference}`);
    const content = this.#content.get(digest ?? '');
    if (!digest || !content) {
      send(404);
      return;
    }
    send(200, content.body, { 'content-type': content.type, 'docker-content-digest': digest });
  }
}

/** Builds a ZIP file, which is all that a JAR is. */
export function makeJar(files: Record<string, string | Buffer>): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, Buffer.from(name), packed);
    directory.push(central, Buffer.from(name));
    offset += 30 + name.length + packed.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, list, end]);
}

/** Has the same layout as a real Lavalink.jar. */
export const makeServerJar = (version: string | null, extra = ''): Buffer =>
  makeJar({
    'META-INF/MANIFEST.MF':
      'Manifest-Version: 1.0\r\nMain-Class: org.springframework.boot.loader.launch.JarLau\r\n ncher\r\nStart-Class: lavalink.server.Launcher\r\n\r\n',
    'BOOT-INF/classes/lavalink/server/Launcher.class': Buffer.from('cafebabe0000003d00', 'hex'),
    ...(version === null
      ? {}
      : { 'BOOT-INF/classes/app.properties': `version=${version}\ngroupId=dev.arbjerg\n` }),
    'extra.txt': extra,
  });
