import semver from 'semver';

/** From calm to risky. `nightly` is a build of the newest code, without a version number. */
export const releaseChannels = ['stable', 'prerelease', 'beta', 'nightly'] as const;
export type ReleaseChannel = (typeof releaseChannels)[number];

/**
 * Lavalink used names such as `3.5`, `3.5-rc4` and `3.3.2.5` before it followed semantic
 * versioning. Returns the closest semantic version, or `null` if it is not a version at all.
 */
export function parseVersion(text: string): string | null {
  const match =
    /^v?(\d{1,6})\.(\d{1,6})(?:\.(\d{1,6}))?(?:\.\d{1,6})?(?:-([\w.-]+))?(?:\+.*)?$/.exec(
      text.trim(),
    );
  if (!match) return null;
  const [, major = '', minor = '', patch = '0', prerelease] = match;
  const version = `${major}.${minor}.${patch}${prerelease === undefined ? '' : `-${prerelease}`}`;
  return semver.valid(version);
}

/** Newest first. Names that are not versions come last. */
export function newestFirst(a: string, b: string): number {
  const [left, right] = [parseVersion(a), parseVersion(b)];
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  // The fourth number of old releases decides between otherwise equal ones.
  return semver.rcompare(left, right) || b.localeCompare(a, 'en', { numeric: true });
}

/** `flagged`: the project itself marked it as a prerelease. */
export function channelOf(version: string, flagged: boolean): ReleaseChannel {
  const parsed = parseVersion(version);
  const label = parsed === null ? undefined : semver.prerelease(parsed)?.[0];
  if (typeof label === 'string' && /^beta/i.test(label)) return 'beta';
  return label !== undefined || flagged ? 'prerelease' : 'stable';
}

/** Which releases somebody who follows a channel may get. Nightly builds are never mixed in. */
export function channelIncludes(followed: ReleaseChannel, offered: ReleaseChannel): boolean {
  if (followed === 'nightly' || offered === 'nightly') return followed === offered;
  return releaseChannels.indexOf(offered) <= releaseChannels.indexOf(followed);
}

/**
 * `outdated`: there is a newer stable release with the same first number. `legacy`: the project
 * has moved on to a higher first number.
 */
export type ReleaseAge = 'current' | 'outdated' | 'legacy' | 'unknown';

export function ageOf(version: string, stableVersions: readonly string[]): ReleaseAge {
  const own = semver.parse(parseVersion(version));
  if (!own) return 'unknown';
  const majorOf = (name: string) => semver.parse(parseVersion(name))?.major ?? -1;
  if (stableVersions.some((other) => majorOf(other) > own.major)) return 'legacy';
  const newer = stableVersions.some(
    (other) => majorOf(other) === own.major && newestFirst(other, version) < 0,
  );
  return newer ? 'outdated' : 'current';
}

/** Java major version, from the variables that Java base images set. */
export function javaFromEnvironment(environment: readonly string[]): number | null {
  const read = (name: string) =>
    environment.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
  const match =
    /^(?:jdk-?|jre-?)?(?:1\.)?(\d{1,2})(?!\d)/.exec(read('JAVA_VERSION') ?? '') ??
    /\/(?:zulu|java|jdk|jre|openjdk|temurin|corretto)-?(?:1\.)?(\d{1,2})(?!\d)[^/]*$/.exec(
      read('JAVA_HOME') ?? '',
    );
  return match ? Number(match[1]) : null;
}

/** Java major version that can run a class file, from its header. */
export function javaFromClassFile(header: Uint8Array): number | null {
  if (header.length < 8) return null;
  const view = new DataView(header.buffer, header.byteOffset, header.length);
  if (view.getUint32(0) !== 0xcafebabe) return null;
  const major = view.getUint16(6);
  return major >= 49 ? major - 44 : null;
}
