import type { ReleaseChannel } from './versions.js';

export interface ReleaseFile {
  readonly name: string;
  readonly size: number;
  /** `null` when the project does not publish one. */
  readonly sha256: string | null;
  readonly url: string;
}

export interface Release {
  readonly version: string;
  /** Name in the source repository, which can differ, for example `v1.2.0`. */
  readonly tag: string;
  readonly channel: ReleaseChannel;
  readonly publishedAt: string;
  readonly notes: string;
  readonly url: string;
  /** JAR files of the server. */
  readonly files: readonly ReleaseFile[];
}

export interface ImageVariant {
  readonly id: string;
  readonly displayName: string;
  /** Appended to the version to form the image tag. */
  readonly tagSuffix: string;
  /** User and group the container runs as, if known. Mounted files must be accessible to them. */
  readonly uid: number | null;
  readonly gid: number | null;
}

/** Everything specific to one server build: official Lavalink, a fork or a custom image. */
export interface DistributionAdapter {
  readonly id: string;
  readonly displayName: string;
  /** GitHub repository with the releases, as `owner/name`. */
  readonly repository: string | null;
  /** Container image without a tag. */
  readonly image: string | null;
  readonly imageVariants: readonly ImageVariant[];
  /** Image tag that moves to each new build of the latest code. */
  readonly nightlyTag: string | null;
  /** Lowest supported Java major version, or `null` when unknown. */
  minimumJava(version: string): number | null;
  /** Maps a build version to the official Lavalink version it corresponds to. */
  lavalinkVersion(version: string): string | null;
}
