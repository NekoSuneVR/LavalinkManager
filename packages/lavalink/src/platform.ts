import type { CompatibilityReport } from './compatibility.js';

/** What is known about a running or planned node. `null` means unknown, never "fine". */
export interface NodeFacts {
  readonly distributionId: string;
  /** Version string exactly as the distribution reports it. */
  readonly version: string | null;
  /** The official Lavalink version this build corresponds to, if known. */
  readonly lavalinkVersion: string | null;
}

export interface UpstreamSource {
  readonly name: string;
  readonly kind: 'documentation' | 'github-releases';
  readonly url: string;
}

export interface VoiceCloseExplanation {
  readonly code: number;
  readonly meaning: string;
  /** Whether it points at a node or client that does not meet the platform's requirements. */
  readonly compatibilityProblem: boolean;
}

/**
 * Everything specific to one voice service. Nothing outside an adapter may assume Discord.
 * An instance can serve several platforms, and each one is checked separately.
 */
export interface PlatformAdapter {
  readonly id: string;
  readonly displayName: string;
  /** Pages and release feeds to watch for changes that could break voice. */
  readonly upstreamSources: readonly UpstreamSource[];
  /** Maven `group:artifact` coordinates of plugins this platform cannot work without. */
  readonly requiredPlugins: readonly string[];
  /** WebSocket paths a reverse proxy must pass in addition to Lavalink's own. */
  readonly extraWebSocketPaths: readonly string[];
  checkCompatibility(node: NodeFacts): CompatibilityReport;
  /** Returns `undefined` for codes the platform does not document or we do not know. */
  explainVoiceClose(code: number): VoiceCloseExplanation | undefined;
}
