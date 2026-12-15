import type { AgentErrorCode } from '@lavalink-manager/shared';

/** A failure that the manager can show and react to. */
export class OperationError extends Error {
  constructor(
    readonly code: AgentErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OperationError';
  }
}
