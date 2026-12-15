export type ReleaseChannel = 'stable' | 'prerelease';

export interface Release {
  readonly version: string;
  readonly channel: ReleaseChannel;
  readonly publishedAt: string;
  readonly notes: string;
  readonly url: string;
}

export interface ImageVariant {
  readonly id: string;
  /** Appended to the version to form the image tag. */
  readonly tagSuffix: string;
  /** User and group the container runs as. Mounted files must be accessible to them. */
  readonly uid: number;
  readonly gid: number;
}

/** Everything specific to one server build: official Lavalink, a fork or a custom image. */
export interface DistributionAdapter {
  readonly id: string;
  readonly displayName: string;
  /** `null` when releases cannot be discovered automatically. */
  readonly releasesUrl: string | null;
  readonly imageVariants: readonly ImageVariant[];
  /** Parses an untrusted response from `releasesUrl`. Throws if it has an unexpected shape. */
  parseReleases(payload: unknown): Release[];
  /** `null` when the variant is unknown to this distribution. */
  imageReference(version: string, variantId: string): string | null;
  /** Lowest supported Java major version, or `null` when unknown. */
  minimumJava(version: string): number | null;
  /** Maps a build version to the official Lavalink version it corresponds to. */
  lavalinkVersion(version: string): string | null;
}
