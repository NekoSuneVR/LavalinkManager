import { z } from 'zod';

import type { Release } from './distribution.js';
import { channelOf } from './versions.js';

const MAX_NOTES = 50_000;
const httpsUrl = z.url({ protocol: /^https$/ });

const githubReleases = z.array(
  z.object({
    tag_name: z.string().min(1).max(200),
    draft: z.boolean(),
    prerelease: z.boolean(),
    published_at: z.string().nullable(),
    body: z.string().nullish(),
    html_url: httpsUrl,
    assets: z
      .array(
        z.object({
          name: z.string().max(255),
          size: z.number().int().nonnegative(),
          digest: z.string().nullish(),
          browser_download_url: httpsUrl,
        }),
      )
      .default([]),
  }),
);

/** Reads an untrusted answer of the GitHub releases API. Throws if it has an unexpected shape. */
export function parseGithubReleases(payload: unknown): Release[] {
  return githubReleases.parse(payload).flatMap((release) => {
    if (release.draft || release.published_at === null) return [];
    const version = release.tag_name.replace(/^v(?=\d)/, '');
    return [
      {
        version,
        tag: release.tag_name,
        channel: channelOf(version, release.prerelease),
        publishedAt: release.published_at,
        notes: (release.body ?? '').slice(0, MAX_NOTES),
        url: release.html_url,
        files: release.assets
          .filter(({ name }) => /\.jar$/i.test(name))
          .map((asset) => ({
            name: asset.name,
            size: asset.size,
            sha256: /^sha256:([a-f0-9]{64})$/.exec(asset.digest ?? '')?.[1] ?? null,
            url: asset.browser_download_url,
          })),
      },
    ];
  });
}

/**
 * Image tags that look like a release. Leaves out variants such as `4.2.0-alpine`, and tags such as
 * `4.2` that move along with 4.2.0, 4.2.1 and so on.
 */
export function releaseTags(tags: readonly string[]): string[] {
  const named = tags.filter((tag) =>
    /^v?\d+\.\d+(\.\d+){0,2}(-(alpha|beta|rc|pre|preview|dev|snapshot|m)[.-]?\d*)?$/i.test(tag),
  );
  return named.filter(
    (tag) => !/^v?\d+\.\d+$/.test(tag) || !named.some((other) => other.startsWith(`${tag}.`)),
  );
}
