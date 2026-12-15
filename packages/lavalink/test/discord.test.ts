import { describe, expect, it } from 'vitest';

import { createCustomPlatform, discord, type NodeFacts } from '../src/index.js';

const node = (lavalinkVersion: string | null): NodeFacts => ({
  distributionId: 'official',
  version: lavalinkVersion,
  lavalinkVersion,
});

describe('Discord compatibility', () => {
  it.each([
    ['3.7.13', 'unsupported'],
    ['4.1.2', 'unsupported'],
    ['4.1.0-beta.1', 'unsupported'],
    ['4.2.0', 'compatible'],
    ['4.3.0', 'compatible'],
    // Possibly fine, but nobody has checked, so never claim they are.
    ['4.2.0-beta.1', 'unverified'],
    ['4.4.0-rc.1', 'unverified'],
    ['5.0.0', 'unverified'],
    ['d6704d20f8b0', 'unverified'],
    [null, 'unverified'],
  ])('reports %s as %s', (version, status) => {
    expect(discord.checkCompatibility(node(version)).status).toBe(status);
  });

  it('always cites sources and mentions the bot client', () => {
    for (const version of ['3.7.13', '4.3.0', null]) {
      const result = discord.checkCompatibility(node(version));
      expect(result.evidence.length).toBeGreaterThan(0);
      expect(result.notes.join(' ')).toContain('client library');
    }
  });

  it('explains the DAVE close code and leaves unknown codes alone', () => {
    expect(discord.explainVoiceClose(4017)?.compatibilityProblem).toBe(true);
    expect(discord.explainVoiceClose(4021)?.compatibilityProblem).toBe(false);
    expect(discord.explainVoiceClose(4999)).toBeUndefined();
  });
});

describe('custom platform', () => {
  const custom = createCustomPlatform({
    id: 'example',
    displayName: 'Example',
    extraWebSocketPaths: ['/v4/example/audio'],
  });

  it('does not inherit Discord rules', () => {
    const result = custom.checkCompatibility(node('3.7.13'));
    expect(result.status).toBe('unverified');
    expect(custom.explainVoiceClose(4017)).toBeUndefined();
  });

  it('keeps the settings an administrator supplied', () => {
    expect(custom.extraWebSocketPaths).toEqual(['/v4/example/audio']);
    expect(custom.requiredPlugins).toEqual([]);
  });
});
