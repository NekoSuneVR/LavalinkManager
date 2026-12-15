import type { PlatformAdapter } from '../platform.js';

export interface CustomPlatformOptions {
  readonly id: string;
  readonly displayName: string;
  readonly requiredPlugins?: readonly string[];
  readonly extraWebSocketPaths?: readonly string[];
}

/** An administrator-defined platform. Core management works; voice checks stay unverified. */
export function createCustomPlatform(options: CustomPlatformOptions): PlatformAdapter {
  return {
    id: options.id,
    displayName: options.displayName,
    upstreamSources: [],
    requiredPlugins: options.requiredPlugins ?? [],
    extraWebSocketPaths: options.extraWebSocketPaths ?? [],
    checkCompatibility: () => ({
      platformId: options.id,
      status: 'unverified',
      summary: `Lavalink Manager has no compatibility information for ${options.displayName}.`,
      notes: [],
      evidence: [],
    }),
    explainVoiceClose: () => undefined,
  };
}
