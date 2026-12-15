import semver from 'semver';

/**
 * What differs between generations of the Lavalink server. Paths are from its API documentation:
 * https://lavalink.dev/api/ for v4, and IMPLEMENTATION.md of 3.7.13 for v3 (checked 2026-12-15).
 */
export interface ServerAdapter {
  readonly id: 'v4' | 'v3';
  readonly displayName: string;
  /** Still receives releases from the Lavalink project. */
  readonly maintained: boolean;
  /** Lowest supported Java major version. */
  readonly minimumJava: number;
  readonly paths: {
    /** Answers with the version as plain text. The same in both generations. */
    readonly version: string;
    readonly info: string;
    readonly stats: string;
    readonly loadTracks: string;
    readonly sessions: string;
    readonly webSocket: string;
  };
}

const pathsUnder = (prefix: string): ServerAdapter['paths'] => ({
  version: '/version',
  info: `${prefix}/info`,
  stats: `${prefix}/stats`,
  loadTracks: `${prefix}/loadtracks`,
  sessions: `${prefix}/sessions`,
  webSocket: `${prefix}/websocket`,
});

export const serverV4: ServerAdapter = {
  id: 'v4',
  displayName: 'Lavalink v4',
  maintained: true,
  minimumJava: 17,
  paths: pathsUnder('/v4'),
};

/** 3.7.13 was announced as the last v3 release. */
export const serverV3: ServerAdapter = {
  id: 'v3',
  displayName: 'Lavalink v3 (legacy)',
  maintained: false,
  minimumJava: 11,
  paths: pathsUnder('/v3'),
};

/**
 * `null` when the version is unknown, or when no adapter fits. Releases before 3.7.0 have no
 * versioned API, and a future v5 needs its own adapter.
 */
export function serverAdapterFor(lavalinkVersion: string | null): ServerAdapter | null {
  const version = semver.parse(lavalinkVersion);
  if (version?.major === 4) return serverV4;
  if (version?.major === 3 && version.minor >= 7) return serverV3;
  return null;
}
