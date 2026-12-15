import semver from 'semver';
import { z } from 'zod';

import type { DistributionAdapter, ImageVariant, Release } from '../distribution.js';

const IMAGE = 'ghcr.io/lavalink-devs/lavalink';

const githubReleases = z.array(
  z.object({
    tag_name: z.string().min(1),
    draft: z.boolean(),
    prerelease: z.boolean(),
    published_at: z.string().nullable(),
    body: z.string().nullish(),
    html_url: z.url({ protocol: /^https$/ }),
  }),
);

// Users from https://lavalink.dev/getting-started/docker (checked 2026-12-15).
const imageVariants: readonly ImageVariant[] = [
  { id: 'ubuntu', tagSuffix: '', uid: 322, gid: 322 },
  { id: 'alpine', tagSuffix: '-alpine', uid: 322, gid: 322 },
  { id: 'distroless', tagSuffix: '-distroless', uid: 65532, gid: 65532 },
];

function parseReleases(payload: unknown): Release[] {
  return githubReleases.parse(payload).flatMap((release) => {
    if (release.draft || release.published_at === null) return [];
    const version = semver.clean(release.tag_name) ?? release.tag_name;
    const prerelease = release.prerelease || semver.prerelease(version) !== null;
    return [
      {
        version,
        channel: prerelease ? ('prerelease' as const) : ('stable' as const),
        publishedAt: release.published_at,
        notes: release.body ?? '',
        url: release.html_url,
      },
    ];
  });
}

function minimumJava(version: string): number | null {
  switch (semver.parse(version)?.major) {
    case 3:
      return 11;
    case 4:
      return 17;
    default:
      return null;
  }
}

export const officialLavalink: DistributionAdapter = {
  id: 'official',
  displayName: 'Lavalink',
  releasesUrl: 'https://api.github.com/repos/lavalink-devs/Lavalink/releases',
  imageVariants,
  parseReleases,
  imageReference(version, variantId) {
    const variant = imageVariants.find(({ id }) => id === variantId);
    return variant ? `${IMAGE}:${version}${variant.tagSuffix}` : null;
  },
  minimumJava,
  // Snapshot builds are named after a commit, so their Lavalink version is unknown.
  lavalinkVersion: (version) => semver.valid(version),
};
