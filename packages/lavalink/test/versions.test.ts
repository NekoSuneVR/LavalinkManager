import { describe, expect, it } from 'vitest';

import {
  ageOf,
  channelIncludes,
  javaFromClassFile,
  javaFromEnvironment,
  newestFirst,
  parseVersion,
} from '../src/index.js';

const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

describe('version names', () => {
  it.each([
    ['4.3.0', '4.3.0'],
    ['v4.0.0-beta.5', '4.0.0-beta.5'],
    ['3.5', '3.5.0'],
    ['3.5-rc4', '3.5.0-rc4'],
    ['3.3.2.5', '3.3.2'],
    ['cb2b3b4', null],
    ['4', null],
    ['latest', null],
    ['', null],
  ])('reads %s as %s', (name, version) => {
    expect(parseVersion(name)).toBe(version);
  });

  it('sorts by version and not by date or text', () => {
    const names = ['4.0.8', 'cb2b3b4', '3.3.2', '4.10.0', '3.3.2.5', '4.10.0-rc.1', '3.3.2.1'];
    expect(names.toSorted(newestFirst)).toEqual([
      '4.10.0',
      '4.10.0-rc.1',
      '4.0.8',
      '3.3.2.5',
      '3.3.2.1',
      '3.3.2',
      'cb2b3b4',
    ]);
  });
});

describe('channels', () => {
  it('lets a riskier channel include calmer releases, except for nightly', () => {
    expect(channelIncludes('stable', 'beta')).toBe(false);
    expect(channelIncludes('beta', 'stable')).toBe(true);
    expect(channelIncludes('beta', 'prerelease')).toBe(true);
    expect(channelIncludes('prerelease', 'beta')).toBe(false);
    expect(channelIncludes('beta', 'nightly')).toBe(false);
    expect(channelIncludes('nightly', 'stable')).toBe(false);
    expect(channelIncludes('nightly', 'nightly')).toBe(true);
  });
});

describe('release age', () => {
  const stable = ['4.3.0', '4.2.2', '3.7.13', '3.3.2.5', '3.3.2'];
  it.each([
    ['4.3.0', 'current'],
    ['4.2.2', 'outdated'],
    ['4.0.0-beta.5', 'outdated'],
    ['4.4.0-rc.1', 'current'],
    ['5.0.0-beta.1', 'current'],
    ['3.7.13', 'legacy'],
    ['cb2b3b4', 'unknown'],
  ])('calls %s %s', (version, age) => {
    expect(ageOf(version, stable)).toBe(age);
  });

  it('works without any stable release', () => {
    expect(ageOf('0.1.0-beta.1', [])).toBe('current');
  });

  it('compares the fourth number too', () => {
    expect(ageOf('3.3.2', ['3.3.2.5', '3.3.2'])).toBe('outdated');
    expect(ageOf('3.3.2.5', ['3.3.2.5', '3.3.2'])).toBe('current');
  });
});

describe('Java versions', () => {
  // All of these are from real Lavalink images.
  it.each([
    [['JAVA_HOME=/opt/java/openjdk', 'JAVA_VERSION=jdk-17.0.21.1+2'], 17],
    [['JAVA_VERSION=25.0.5.1'], 25],
    [['JAVA_HOME=/usr/lib/jvm/zulu25'], 25],
    [['JAVA_VERSION=1.8.0_392'], 8],
    [['JAVA_HOME=/opt/java/openjdk'], null],
    [['PATH=/bin'], null],
  ])('reads %j as %s', (environment, java) => {
    expect(javaFromEnvironment(environment)).toBe(java);
  });

  it('reads the header of a class file', () => {
    expect(javaFromClassFile(bytes('cafebabe0000003d'))).toBe(17);
    expect(javaFromClassFile(bytes('cafebabe00000037'))).toBe(11);
    expect(javaFromClassFile(bytes('504b030400000000'))).toBeNull();
    expect(javaFromClassFile(new Uint8Array(3))).toBeNull();
  });
});
