import { createHash } from 'node:crypto';

import { javaFromEnvironment } from '@lavalink-manager/lavalink';
import { z } from 'zod';

import type { OutboundResponse } from '../security/outbound.js';
import { header, LimitedError, request, retryTime, type UpstreamOptions } from './upstream.js';

const TOKEN_MS = 4 * 60_000;
const MAX_TAG_PAGES = 10;
const manifestTypes = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const descriptor = z.object({
  digest: digestSchema,
  platform: z
    .object({ architecture: z.string(), os: z.string(), variant: z.string().optional() })
    .optional(),
});
const manifestSchema = z.union([
  z.object({ manifests: z.array(descriptor).min(1) }),
  z.object({ config: z.object({ digest: digestSchema }) }),
]);
const configSchema = z.object({
  architecture: z.string(),
  variant: z.string().optional(),
  created: z.string().optional(),
  config: z
    .object({
      Env: z.array(z.string()).nullish(),
      Labels: z.record(z.string(), z.string()).nullish(),
    })
    .nullish(),
});

export interface ImageDetails {
  readonly digest: string;
  readonly architectures: readonly string[];
  readonly java: number | null;
  readonly builtAt: number | null;
  /** Commit it was built from, if the image says so. */
  readonly revision: string | null;
}

/** Splits a name as Docker does: without a registry it is on Docker Hub. */
export function parseImageName(image: string): { registry: string; path: string } {
  const [first = '', ...rest] = image.split('/');
  if (rest.length > 0 && (/[.:]/.test(first) || first === 'localhost')) {
    const path = rest.join('/');
    const isHub = first === 'docker.io' || first === 'index.docker.io';
    if (!isHub) return { registry: first, path };
    return { registry: 'docker.io', path: rest.length === 1 ? `library/${path}` : path };
  }
  return { registry: 'docker.io', path: rest.length === 0 ? `library/${image}` : image };
}

/** Docker writes `arm64`, although some images say `arm64/v8`. */
const platformName = (architecture: string, variant: string | undefined) =>
  variant && !(architecture === 'arm64' && variant === 'v8')
    ? `${architecture}/${variant}`
    : architecture;

const parseTime = (text: string | undefined): number | null => {
  const time = Date.parse(text ?? '');
  // Reproducible builds use 1970 or 1980, which says nothing.
  return Number.isNaN(time) || time < Date.UTC(2010, 0) ? null : time;
};

/** Reads public images, without an account and without downloading them. */
export class Registry {
  readonly #tokens = new Map<string, { value: string; expiresAt: number }>();
  readonly #limits = new Map<string, number>();

  constructor(private readonly options: UpstreamOptions = {}) {}

  /**
   * Returns `null` if there is no such tag. Returns only the digest if it is `knownDigest`, because
   * the rest cannot have changed.
   */
  async inspect(
    image: string,
    tag: string,
    knownDigest?: string,
  ): Promise<ImageDetails | { readonly unchanged: string } | null> {
    // Asking for the header only is cheap, and Docker Hub does not count it as a download.
    const head = await this.#get(image, `manifests/${tag}`, 'HEAD');
    if (head === null) return null;
    const named = digestSchema.safeParse(header(head, 'docker-content-digest'));
    if (named.success && named.data === knownDigest) return { unchanged: named.data };

    const top = await this.#manifest(image, named.success ? named.data : tag);
    let architectures: string[] = [];
    let { manifest } = top;
    if ('manifests' in manifest) {
      const usable = manifest.manifests.filter(
        ({ platform }) => platform?.os === 'linux' && platform.architecture !== 'unknown',
      );
      const first = usable.find((m) => m.platform?.architecture === 'amd64') ?? usable[0];
      if (!first) throw new Error(`${image}:${tag} has no Linux image`);
      architectures = [
        ...new Set(
          usable.map(({ platform }) =>
            platformName(platform?.architecture ?? '', platform?.variant),
          ),
        ),
      ];
      ({ manifest } = await this.#manifest(image, first.digest));
    }
    if (!('config' in manifest)) throw new Error(`${image}:${tag} could not be read`);

    const { body } = await this.#content(image, 'blobs', manifest.config.digest);
    const config = configSchema.parse(JSON.parse(body.toString('utf8')));
    if (architectures.length === 0) {
      architectures = [platformName(config.architecture, config.variant)];
    }
    const revision = config.config?.Labels?.['org.opencontainers.image.revision'];
    return {
      digest: top.digest,
      architectures,
      java: javaFromEnvironment(config.config?.Env ?? []),
      builtAt: parseTime(config.created),
      revision: revision !== undefined && /^[a-f0-9]{40}$/.test(revision) ? revision : null,
    };
  }

  /** `complete` is false if the image has more tags than were read. */
  async tags(image: string): Promise<{ tags: string[]; complete: boolean }> {
    const tags: string[] = [];
    let path = 'tags/list?n=1000';
    for (let page = 0; page < MAX_TAG_PAGES; page += 1) {
      const response = await this.#get(image, path, 'GET');
      if (response === null) throw new Error(`There is no public image called ${image}`);
      const answer = z
        .object({ tags: z.array(z.string()).nullable() })
        .parse(JSON.parse(response.body.toString('utf8')));
      tags.push(...(answer.tags ?? []));
      const next = /<[^>]*\/tags\/list\?([^>]+)>;\s*rel="?next/.exec(
        header(response, 'link') ?? '',
      );
      if (!next) return { tags, complete: true };
      path = `tags/list?${next[1] ?? ''}`;
    }
    return { tags, complete: false };
  }

  async #manifest(image: string, reference: string) {
    const { body, digest } = await this.#content(image, 'manifests', reference);
    const parsed = manifestSchema.safeParse(JSON.parse(body.toString('utf8')));
    if (!parsed.success) throw new Error(`${image}@${digest} has an unknown format`);
    return { digest, manifest: parsed.data };
  }

  /** Everything is named after its content, so check that the registry sent the right thing. */
  async #content(image: string, kind: 'manifests' | 'blobs', reference: string) {
    const response = await this.#get(image, `${kind}/${reference}`, 'GET');
    if (response === null) throw new Error(`${image} changed while it was read`);
    const digest = `sha256:${createHash('sha256').update(response.body).digest('hex')}`;
    if (reference.startsWith('sha256:') && reference !== digest) {
      throw new Error(`The registry sent wrong content for ${image}@${reference}`);
    }
    return { body: response.body, digest };
  }

  async #get(
    image: string,
    path: string,
    method: 'GET' | 'HEAD',
  ): Promise<OutboundResponse | null> {
    const { registry, path: name } = parseImageName(image);
    const limitedUntil = this.#limits.get(registry) ?? 0;
    if (limitedUntil > Date.now()) throw new LimitedError(registry, limitedUntil);

    const host = registry === 'docker.io' ? 'registry-1.docker.io' : registry;
    const base = this.options.registries?.[registry] ?? `https://${host}`;
    const allowedPrivateHosts = this.options.allowedPrivateHosts ?? [];
    const send = () => {
      const token = this.#tokens.get(image);
      return request(`${base}/v2/${name}/${path}`, {
        method,
        headers: {
          accept: path.startsWith('manifests/') ? manifestTypes : '*/*',
          ...(token && token.expiresAt > Date.now()
            ? { authorization: `Bearer ${token.value}` }
            : {}),
        },
        allowedPrivateHosts,
      });
    };

    let response = await send();
    if (response.status === 401) {
      const value = await this.#token(header(response, 'www-authenticate') ?? '', name);
      if (value !== null) {
        this.#tokens.set(image, { value, expiresAt: Date.now() + TOKEN_MS });
        response = await send();
      }
    }
    const retryAt = retryTime(response);
    if (retryAt !== null) {
      this.#limits.set(registry, retryAt);
      throw new LimitedError(registry, retryAt);
    }
    if (response.status === 404) return null;
    if (response.status === 401 || response.status === 403) {
      throw new Error(`${image} does not exist, or is not public`);
    }
    if (response.status !== 200) throw new Error(`${registry} answered with ${response.status}`);
    return response;
  }

  /** Public images need a token too, which anybody can get. */
  async #token(challenge: string, name: string): Promise<string | null> {
    const parameter = (key: string) => new RegExp(`${key}="([^"]*)"`).exec(challenge)?.[1];
    const realm = parameter('realm');
    if (!/^bearer /i.test(challenge) || realm === undefined || !URL.canParse(realm)) return null;
    const url = new URL(realm);
    const service = parameter('service');
    if (service !== undefined) url.searchParams.set('service', service);
    url.searchParams.set('scope', `repository:${name}:pull`);
    const response = await request(url, {
      allowedPrivateHosts: this.options.allowedPrivateHosts ?? [],
    });
    const retryAt = retryTime(response);
    if (retryAt !== null) throw new LimitedError(url.host, retryAt);
    if (response.status !== 200) return null;
    const answer = z
      .object({ token: z.string().optional(), access_token: z.string().optional() })
      .safeParse(JSON.parse(response.body.toString('utf8')));
    return answer.success ? (answer.data.token ?? answer.data.access_token ?? null) : null;
  }
}
