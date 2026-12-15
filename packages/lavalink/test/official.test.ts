import { describe, expect, it } from 'vitest';

import { officialLavalink } from '../src/index.js';

const release = (overrides: Record<string, unknown> = {}) => ({
  tag_name: '4.3.0',
  draft: false,
  prerelease: false,
  published_at: '2026-12-12T00:10:37Z',
  body: 'Notes',
  html_url: 'https://github.com/lavalink-devs/Lavalink/releases/tag/4.3.0',
  ...overrides,
});

describe('official Lavalink releases', () => {
  it('maps a stable release', () => {
    expect(officialLavalink.parseReleases([release()])).toEqual([
      {
        version: '4.3.0',
        channel: 'stable',
        publishedAt: '2026-12-12T00:10:37Z',
        notes: 'Notes',
        url: 'https://github.com/lavalink-devs/Lavalink/releases/tag/4.3.0',
      },
    ]);
  });

  it('strips a leading v and tolerates empty notes', () => {
    const [parsed] = officialLavalink.parseReleases([release({ tag_name: 'v4.0.0', body: null })]);
    expect(parsed).toMatchObject({ version: '4.0.0', notes: '' });
  });

  it('treats beta tags as prereleases even when GitHub does not', () => {
    const [parsed] = officialLavalink.parseReleases([release({ tag_name: '4.4.0-beta.1' })]);
    expect(parsed?.channel).toBe('prerelease');
  });

  it('skips drafts', () => {
    const drafts = [release({ draft: true }), release({ published_at: null })];
    expect(officialLavalink.parseReleases(drafts)).toEqual([]);
  });

  it.each([
    ['an API error object', { message: 'API rate limit exceeded' }],
    ['a missing tag', [release({ tag_name: undefined })]],
    ['an unsafe link', [release({ html_url: 'javascript:alert(1)' })]],
  ])('rejects %s', (_name, payload) => {
    expect(() => officialLavalink.parseReleases(payload)).toThrow();
  });
});

describe('official Lavalink builds', () => {
  it('builds image references', () => {
    const image = 'ghcr.io/lavalink-devs/lavalink:4.3.0';
    expect(officialLavalink.imageReference('4.3.0', 'ubuntu')).toBe(image);
    expect(officialLavalink.imageReference('4.3.0', 'alpine')).toBe(`${image}-alpine`);
    expect(officialLavalink.imageReference('4.3.0', 'missing')).toBeNull();
  });

  it('knows documented Java requirements only', () => {
    expect(officialLavalink.minimumJava('3.7.13')).toBe(11);
    expect(officialLavalink.minimumJava('4.3.0')).toBe(17);
    expect(officialLavalink.minimumJava('5.0.0')).toBeNull();
    expect(officialLavalink.minimumJava('d6704d20f8b0')).toBeNull();
  });

  it('does not guess a version for snapshot builds', () => {
    expect(officialLavalink.lavalinkVersion('4.3.0')).toBe('4.3.0');
    expect(officialLavalink.lavalinkVersion('d6704d20f8b0')).toBeNull();
  });
});
