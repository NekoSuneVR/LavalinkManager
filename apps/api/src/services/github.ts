import { parseGithubReleases, type Release } from '@lavalink-manager/lavalink';
import { z } from 'zod';

import type { Settings } from './settings.js';
import { header, LimitedError, request, retryTime, type UpstreamOptions } from './upstream.js';
import type { Db } from '@lavalink-manager/db';

const PER_PAGE = 100;
const MAX_PAGES = 5;
const LIMIT_KEY = 'github.retry-at';

export interface GithubReleases {
  readonly etag: string | null;
  readonly releases: readonly Release[];
  /** False if there are more than were read, so that missing ones mean nothing. */
  readonly complete: boolean;
}

/** Public data only, without an account. GitHub allows 60 requests an hour for each address. */
export class Github {
  constructor(
    private readonly db: Db,
    private readonly settings: Settings,
    private readonly options: UpstreamOptions = {},
  ) {}

  /** Returns `null` if nothing changed since the answer with this ETag. */
  async releases(repository: string, etag: string | null): Promise<GithubReleases | null> {
    const retryAt = await this.settings.get(LIMIT_KEY, z.number(), 0);
    if (retryAt > Date.now()) throw new LimitedError('GitHub', retryAt);

    const releases: Release[] = [];
    let firstEtag: string | null = null;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const base = this.options.githubApi ?? 'https://api.github.com';
      const response = await request(
        `${base}/repos/${repository}/releases?per_page=${PER_PAGE}&page=${page}`,
        {
          headers: {
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            ...(page === 1 && etag !== null ? { 'if-none-match': etag } : {}),
          },
          maxBytes: 20 * 1024 * 1024,
          allowedPrivateHosts: this.options.allowedPrivateHosts ?? [],
        },
      );
      if (page === 1 && response.status === 304) return null;
      const limitedUntil = retryTime(response);
      if (limitedUntil !== null) {
        // Counts for every repository, and still counts after a restart.
        await this.settings.set(this.db, LIMIT_KEY, limitedUntil);
        throw new LimitedError('GitHub', limitedUntil);
      }
      if (response.status === 404) {
        throw new Error(`GitHub has no public repository called ${repository}`);
      }
      if (response.status !== 200) throw new Error(`GitHub answered with ${response.status}`);
      if (page === 1) firstEtag = header(response, 'etag') ?? null;

      let found: readonly Release[];
      let count: number;
      try {
        const payload: unknown = JSON.parse(response.body.toString('utf8'));
        found = parseGithubReleases(payload);
        count = Array.isArray(payload) ? payload.length : 0;
      } catch (error) {
        throw new Error('GitHub sent an answer that could not be read', { cause: error });
      }
      releases.push(...found);
      if (count < PER_PAGE) return { etag: firstEtag, releases, complete: true };
    }
    return { etag: firstEtag, releases, complete: false };
  }
}
