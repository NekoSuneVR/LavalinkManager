import { randomToken } from '@lavalink-manager/crypto';

const VALID_MS = 30 * 60_000;

interface Ticket {
  readonly sha256: string;
  readonly expiresAt: number;
}

/**
 * Permission for an agent to download one stored file. Kept in memory only: after a restart of the
 * manager, the job that needed it makes a new one.
 */
export class Tickets {
  readonly #tickets = new Map<string, Ticket>();

  create(sha256: string): string {
    const now = Date.now();
    for (const [id, { expiresAt }] of this.#tickets) {
      if (expiresAt < now) this.#tickets.delete(id);
    }
    const id = randomToken();
    this.#tickets.set(id, { sha256, expiresAt: now + VALID_MS });
    return id;
  }

  /** The checksum of the file, or null. A ticket works again when a download was interrupted. */
  read(id: string): string | null {
    const ticket = this.#tickets.get(id);
    return ticket && ticket.expiresAt >= Date.now() ? ticket.sha256 : null;
  }

  drop(id: string): void {
    this.#tickets.delete(id);
  }
}
