import type { DistributionAdapter } from '../distribution.js';
import { serverAdapterFor } from '../server.js';
import { parseVersion } from '../versions.js';

/** Images and users from https://lavalink.dev/getting-started/docker (checked 2026-12-15). */
export const officialLavalink: DistributionAdapter = {
  id: 'official',
  displayName: 'Lavalink',
  repository: 'lavalink-devs/Lavalink',
  image: 'ghcr.io/lavalink-devs/lavalink',
  imageVariants: [
    { id: 'ubuntu', displayName: 'Ubuntu', tagSuffix: '', uid: 322, gid: 322 },
    { id: 'alpine', displayName: 'Alpine', tagSuffix: '-alpine', uid: 322, gid: 322 },
    {
      id: 'distroless',
      displayName: 'Distroless',
      tagSuffix: '-distroless',
      uid: 65532,
      gid: 65532,
    },
  ],
  // The project builds each branch. New work lands on `dev`, and `master` follows at a release.
  nightlyTag: 'dev',
  minimumJava: (version) => serverAdapterFor(parseVersion(version))?.minimumJava ?? null,
  // Nightly builds are named after a commit, so their Lavalink version is unknown.
  lavalinkVersion: parseVersion,
};
