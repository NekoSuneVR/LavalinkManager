import type { DistributionAdapter } from '../distribution.js';
import { serverAdapterFor } from '../server.js';
import { parseVersion } from '../versions.js';

export interface CustomDistributionOptions {
  readonly id: string;
  readonly displayName: string;
  readonly repository: string | null;
  readonly image: string | null;
  readonly nightlyTag: string | null;
  /** An administrator confirmed that version 4.2.0 of it is based on Lavalink 4.2.0. */
  readonly followsLavalinkVersions: boolean;
}

/** A fork, custom image or set of JAR files that an administrator added. */
export function createCustomDistribution({
  followsLavalinkVersions,
  ...options
}: CustomDistributionOptions): DistributionAdapter {
  const lavalinkVersion = (version: string) =>
    followsLavalinkVersions ? parseVersion(version) : null;
  return {
    ...options,
    imageVariants: options.image
      ? [{ id: 'default', displayName: 'Default', tagSuffix: '', uid: null, gid: null }]
      : [],
    minimumJava: (version) => serverAdapterFor(lavalinkVersion(version))?.minimumJava ?? null,
    lavalinkVersion,
  };
}
