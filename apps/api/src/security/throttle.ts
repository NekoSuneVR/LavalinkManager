interface Entry {
  count: number;
  resetAt: number;
}

/** Counts failures in memory. Cleared by a restart, which is acceptable for slowing guesses. */
export class Throttle {
  readonly #entries = new Map<string, Entry>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  isBlocked(key: string): boolean {
    const entry = this.#entries.get(key);
    return entry !== undefined && entry.resetAt > Date.now() && entry.count >= this.limit;
  }

  fail(key: string): void {
    const now = Date.now();
    const entry = this.#entries.get(key);
    if (entry && entry.resetAt > now) {
      entry.count += 1;
      return;
    }
    if (this.#entries.size >= 10_000) {
      for (const [old, { resetAt }] of this.#entries) {
        if (resetAt <= now) this.#entries.delete(old);
      }
    }
    this.#entries.set(key, { count: 1, resetAt: now + this.windowMs });
  }

  clear(key: string): void {
    this.#entries.delete(key);
  }
}
