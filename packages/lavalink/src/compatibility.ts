export const compatibilityStatuses = [
  'compatible',
  'update-available',
  'warning',
  'unsupported',
  'breaking-change',
  'unverified',
  'waiting-for-upstream',
] as const;

export type CompatibilityStatus = (typeof compatibilityStatuses)[number];

/** A claim we rely on, where it came from, and when a person or job last confirmed it. */
export interface Evidence {
  readonly claim: string;
  readonly url: string;
  /** ISO 8601 date. */
  readonly checkedAt: string;
}

export interface CompatibilityReport {
  readonly platformId: string;
  readonly status: CompatibilityStatus;
  readonly summary: string;
  /** Things the administrator may still need to do, such as updating a bot library. */
  readonly notes: readonly string[];
  readonly evidence: readonly Evidence[];
}
