import semver from 'semver';

import type { CompatibilityReport, CompatibilityStatus, Evidence } from '../compatibility.js';
import type { NodeFacts, PlatformAdapter, VoiceCloseExplanation } from '../platform.js';

const FIRST_DAVE_VERSION = '4.2.0';
/** Later major versions may change voice handling, so they need a fresh review. */
const REVIEWED_MAJOR = 4;

const daveRequired: Evidence = {
  claim: 'Discord has only supported end-to-end encrypted (DAVE) calls since 1 March 2026.',
  url: 'https://docs.discord.com/developers/topics/voice-connections',
  checkedAt: '2026-12-15',
};

const daveInLavalink: Evidence = {
  claim: 'Lavalink 4.2.0 is the first release with DAVE support and needs an updated client.',
  url: 'https://github.com/lavalink-devs/Lavalink/blob/master/CHANGELOG.md',
  checkedAt: '2026-12-15',
};

const clientNote =
  'The bot must also use a Lavalink client library that supports DAVE and sends channelId in the voice state.';

const closeCodes = new Map<number, VoiceCloseExplanation>(
  [
    { code: 4006, meaning: 'The voice session is no longer valid.', compatibilityProblem: false },
    {
      code: 4016,
      meaning: 'Discord did not recognise the encryption mode.',
      compatibilityProblem: true,
    },
    {
      code: 4017,
      meaning: 'The channel requires end-to-end encryption (DAVE).',
      compatibilityProblem: true,
    },
    { code: 4021, meaning: 'Disconnected by a rate limit.', compatibilityProblem: false },
    { code: 4022, meaning: 'The call was ended.', compatibilityProblem: false },
  ].map((entry) => [entry.code, entry]),
);

function report(status: CompatibilityStatus, summary: string, notes: string[] = []) {
  return {
    platformId: 'discord',
    status,
    summary,
    notes,
    evidence: [daveRequired, daveInLavalink],
  } satisfies CompatibilityReport;
}

function checkCompatibility(node: NodeFacts): CompatibilityReport {
  const version = semver.parse(node.lavalinkVersion);
  if (!version) {
    return report(
      'unverified',
      'The matching official Lavalink version is unknown, so DAVE support cannot be confirmed.',
      [clientNote],
    );
  }

  // Compare without the prerelease tag: 4.2.0-beta.1 sorts below 4.2.0 but may include DAVE.
  const core = `${String(version.major)}.${String(version.minor)}.${String(version.patch)}`;
  if (semver.lt(core, FIRST_DAVE_VERSION)) {
    return report(
      'unsupported',
      `Lavalink ${version.version} has no DAVE support, which Discord voice requires. Use ${FIRST_DAVE_VERSION} or newer.`,
      [clientNote],
    );
  }
  if (version.prerelease.length > 0 || version.major > REVIEWED_MAJOR) {
    return report(
      'unverified',
      `Lavalink ${version.version} has not been reviewed against Discord's voice requirements.`,
      [clientNote],
    );
  }
  return report('compatible', `Lavalink ${version.version} supports DAVE.`, [clientNote]);
}

export const discord: PlatformAdapter = {
  id: 'discord',
  displayName: 'Discord',
  upstreamSources: [
    {
      name: 'Discord voice documentation',
      kind: 'documentation',
      url: 'https://docs.discord.com/developers/topics/voice-connections',
    },
    {
      name: 'Discord API changes',
      kind: 'documentation',
      url: 'https://docs.discord.com/developers/change-log',
    },
    {
      name: 'Koe (Lavalink voice library)',
      kind: 'github-releases',
      url: 'https://api.github.com/repos/KyokoBot/koe/releases',
    },
    {
      name: 'libdave-jvm (DAVE library)',
      kind: 'github-releases',
      url: 'https://api.github.com/repos/KyokoBot/libdave-jvm/releases',
    },
  ],
  requiredPlugins: [],
  extraWebSocketPaths: [],
  checkCompatibility,
  explainVoiceClose: (code) => closeCodes.get(code),
};
