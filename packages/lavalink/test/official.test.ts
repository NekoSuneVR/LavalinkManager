import { describe, expect, it } from 'vitest';

import {
  createCustomDistribution,
  officialLavalink,
  parseGithubReleases,
  releaseTags,
  serverAdapterFor,
} from '../src/index.js';

const digest = 'bb1f0deb2439fa61d13fd7ac2eaf30ce4efa1f4d8cc622d5cacebdae019219ca';
const page = 'https://github.com/lavalink-devs/Lavalink/releases';
const asset = (name: string, value: string | null = `sha256:${digest}`) => ({
  name,
  size: 96_253_117,
  digest: value,
  browser_download_url: `${page}/download/4.3.0/${name}`,
});
const release = (overrides: Record<string, unknown> = {}) => ({
  tag_name: '4.3.0',
  draft: false,
  prerelease: false,
  published_at: '2026-12-12T00:10:37Z',
  body: 'Notes',
  html_url: `${page}/tag/4.3.0`,
  assets: [],
  ...overrides,
});

describe('GitHub releases', () => {
  it('maps a stable release with its JAR files', () => {
    const assets = [asset('Lavalink.jar'), asset('old.jar', null), asset('checksums.txt')];
    expect(parseGithubReleases([release({ assets })])).toEqual([
      {
        version: '4.3.0',
        tag: '4.3.0',
        channel: 'stable',
        publishedAt: '2026-12-12T00:10:37Z',
        notes: 'Notes',
        url: `${page}/tag/4.3.0`,
        files: [
          {
            name: 'Lavalink.jar',
            size: 96_253_117,
            sha256: digest,
            url: `${page}/download/4.3.0/Lavalink.jar`,
          },
          expect.objectContaining({ name: 'old.jar', sha256: null }),
        ],
      },
    ]);
  });

  it('strips a leading v, keeps the tag and tolerates empty notes', () => {
    const [parsed] = parseGithubReleases([release({ tag_name: 'v4.0.0', body: null })]);
    expect(parsed).toMatchObject({ version: '4.0.0', tag: 'v4.0.0', notes: '' });
  });

  it.each([
    ['4.4.0-beta.1', false, 'beta'],
    ['4.4.0-rc.1', false, 'prerelease'],
    ['3.5-rc4', true, 'prerelease'],
    ['4.4.0', true, 'prerelease'],
    ['3.3.2.5', false, 'stable'],
  ])('puts %s (flagged: %s) in the %s channel', (tag_name, prerelease, channel) => {
    expect(parseGithubReleases([release({ tag_name, prerelease })])[0]?.channel).toBe(channel);
  });

  it('skips drafts', () => {
    const drafts = [release({ draft: true }), release({ published_at: null })];
    expect(parseGithubReleases(drafts)).toEqual([]);
  });

  it.each([
    ['an API error object', { message: 'API rate limit exceeded' }],
    ['a missing tag', [release({ tag_name: undefined })]],
    ['an unsafe link', [release({ html_url: 'javascript:alert(1)' })]],
  ])('rejects %s', (_name, payload) => {
    expect(() => parseGithubReleases(payload)).toThrow();
  });
});

describe('official Lavalink builds', () => {
  it('knows documented Java requirements only', () => {
    expect(officialLavalink.minimumJava('3.7.13')).toBe(11);
    expect(officialLavalink.minimumJava('4.3.0')).toBe(17);
    expect(officialLavalink.minimumJava('3.4')).toBeNull();
    expect(officialLavalink.minimumJava('5.0.0')).toBeNull();
    expect(officialLavalink.minimumJava('d6704d20f8b0')).toBeNull();
  });

  it('does not guess a version for nightly builds', () => {
    expect(officialLavalink.lavalinkVersion('4.3.0')).toBe('4.3.0');
    expect(officialLavalink.lavalinkVersion('3.4')).toBe('3.4.0');
    expect(officialLavalink.lavalinkVersion('d6704d20f8b0')).toBeNull();
  });
});

describe('custom distributions', () => {
  const options = {
    id: 'fork',
    displayName: 'Fork',
    repository: 'someone/fork',
    image: 'ghcr.io/someone/fork',
    nightlyTag: null,
  };

  it('claims nothing about Lavalink unless an administrator confirmed it', () => {
    const own = createCustomDistribution({ ...options, followsLavalinkVersions: false });
    expect(own.lavalinkVersion('4.3.0')).toBeNull();
    expect(own.minimumJava('4.3.0')).toBeNull();
    const same = createCustomDistribution({ ...options, followsLavalinkVersions: true });
    expect(same.lavalinkVersion('4.3.0')).toBe('4.3.0');
    expect(same.minimumJava('4.3.0')).toBe(17);
  });

  it('finds releases among image tags', () => {
    const tags = [
      'latest',
      'dev',
      '4.2',
      '4.2.0',
      '4.2.0-alpine',
      'v1.0',
      '4',
      'cb2b3b4',
      '5.0.0-rc.1',
    ];
    expect(releaseTags(tags)).toEqual(['4.2.0', 'v1.0', '5.0.0-rc.1']);
  });
});

describe('server adapters', () => {
  it.each([
    ['4.3.0', 'v4', '/v4/websocket'],
    ['4.0.0-beta.5', 'v4', '/v4/websocket'],
    ['3.7.13', 'v3', '/v3/websocket'],
  ])('uses the API of %s', (version, id, webSocket) => {
    const adapter = serverAdapterFor(version);
    expect(adapter?.id).toBe(id);
    expect(adapter?.paths.webSocket).toBe(webSocket);
    expect(adapter?.paths.version).toBe('/version');
  });

  it.each(['3.6.2', '5.0.0', null])('has none for %s', (version) => {
    expect(serverAdapterFor(version)).toBeNull();
  });
});
