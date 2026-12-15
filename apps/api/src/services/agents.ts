import { randomUUID } from 'node:crypto';

import type { Redactor } from '@lavalink-manager/crypto';
import {
  agentCloseCodes,
  type AgentErrorCode,
  encodeMessage,
  type FromAgent,
  type OperationInput,
  type OperationName,
  type OperationOutput,
  operations,
} from '@lavalink-manager/shared';

import { ApiError } from '../errors.js';

const statusCodes: Record<AgentErrorCode, number> = {
  invalid: 400,
  not_managed: 403,
  not_found: 404,
  conflict: 409,
  port_in_use: 409,
  cancelled: 409,
  failed: 502,
  docker_unavailable: 503,
  timeout: 504,
};

/** An operation that did not succeed. `code` is an `AgentErrorCode` or `host_offline`. */
export class AgentError extends ApiError {
  constructor(code: AgentErrorCode | 'host_offline', message: string) {
    super(code === 'host_offline' ? 503 : statusCodes[code], code, message);
  }
}

export interface RunOptions {
  /**
   * Give the same ID when repeating an operation after a crash. The agent then answers with the
   * first result instead of doing it twice.
   */
  readonly operationId?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (percent: number, message: string) => void;
}

interface Pending {
  readonly hostId: string;
  readonly command: string;
  readonly onProgress: RunOptions['onProgress'];
  readonly settle: (result: FinishedResult) => void;
}
type FinishedResult = Extract<FromAgent, { type: 'result' }>['payload']['result'];

/** The part of a WebSocket that is needed here. */
export interface AgentSocket {
  send(message: string): void;
  close(code: number, reason: string): void;
}

/** Extra time for the agent to say itself that an operation took too long. */
const GRACE_MS = 10_000;

/** Holds the connections to all agents, and sends them operations. */
export class Agents {
  readonly #sockets = new Map<string, AgentSocket>();
  /** Hosts whose agent was welcomed. Nothing is sent to the others, because they may be refused. */
  readonly #ready = new Set<string>();
  readonly #pending = new Map<string, Pending>();

  constructor(private readonly redactor: Redactor) {}

  isOnline(hostId: string): boolean {
    return this.#ready.has(hostId);
  }

  /** A host has one connection. A newer one takes over, because the older one is probably dead. */
  attach(hostId: string, socket: AgentSocket): void {
    this.#sockets.get(hostId)?.close(agentCloseCodes.replaced, 'Replaced');
    this.#sockets.set(hostId, socket);
    this.#ready.delete(hostId);
  }

  /** Starts sending, beginning with what the agent may have missed. Call after it was welcomed. */
  resume(hostId: string, socket: AgentSocket): void {
    if (this.#sockets.get(hostId) !== socket) return;
    this.#ready.add(hostId);
    for (const pending of this.#pending.values()) {
      if (pending.hostId === hostId) this.#sockets.get(hostId)?.send(pending.command);
    }
  }

  /** Returns false if a newer connection already took over. */
  detach(hostId: string, socket: AgentSocket): boolean {
    if (this.#sockets.get(hostId) !== socket) return false;
    this.#ready.delete(hostId);
    return this.#sockets.delete(hostId);
  }

  /** Ends the connection at once, and everything that still waits for an answer. */
  disconnect(hostId: string, code: number, reason: string): void {
    this.#sockets.get(hostId)?.close(code, reason);
    this.#sockets.delete(hostId);
    this.#ready.delete(hostId);
    for (const [id, pending] of this.#pending) {
      if (pending.hostId !== hostId) continue;
      this.#pending.delete(id);
      pending.settle({ ok: false, code: 'cancelled', message: reason });
    }
  }

  stop(): void {
    for (const hostId of [...this.#sockets.keys()]) {
      this.disconnect(hostId, 1001, 'The manager is stopping');
    }
  }

  receive(hostId: string, message: Extract<FromAgent, { type: 'progress' | 'result' }>): void {
    const { operationId } = message.payload;
    const pending = this.#pending.get(operationId);
    // Late answers are normal. Answers for another host are not, and are ignored too.
    if (pending?.hostId !== hostId) return;
    if (message.type === 'progress') {
      const { percent, message: text } = message.payload;
      pending.onProgress?.(percent, this.redactor.text(text));
    } else {
      this.#pending.delete(operationId);
      pending.settle(message.payload.result);
    }
  }

  /**
   * Runs one operation on a host and waits for the result. A short interruption of the connection
   * does not matter: the agent goes on, and gives its answer when it is back.
   */
  async run<N extends OperationName>(
    hostId: string,
    operation: N,
    input: OperationInput<N>,
    options: RunOptions = {},
  ): Promise<OperationOutput<N>> {
    const { operationId = randomUUID(), timeoutMs = 30_000, signal, onProgress } = options;
    const socket = this.#sockets.get(hostId);
    if (!socket || !this.isOnline(hostId))
      throw new AgentError('host_offline', 'The agent on this host is not connected');
    if (signal?.aborted) throw new AgentError('cancelled', 'The operation was cancelled');
    if (this.#pending.has(operationId)) {
      throw new AgentError('conflict', 'This operation is already running');
    }

    const command = encodeMessage({
      type: 'command',
      payload: { operationId, operation, input, timeoutMs },
    });
    let timer: NodeJS.Timeout | undefined;
    const giveUp = (code: AgentErrorCode, message: string) => {
      const pending = this.#pending.get(operationId);
      if (!pending) return;
      this.#pending.delete(operationId);
      const cancel = encodeMessage({ type: 'cancel', payload: { operationId } });
      this.#sockets.get(hostId)?.send(cancel);
      pending.settle({ ok: false, code, message });
    };
    const onAbort = () => {
      giveUp('cancelled', 'The operation was cancelled');
    };
    const result = await new Promise<FinishedResult>((resolve) => {
      this.#pending.set(operationId, { hostId, command, onProgress, settle: resolve });
      timer = setTimeout(() => {
        giveUp('timeout', 'The host did not answer in time');
      }, timeoutMs + GRACE_MS);
      signal?.addEventListener('abort', onAbort);
      socket.send(command);
    });
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);

    if (!result.ok) throw new AgentError(result.code, this.redactor.text(result.message));
    const output = operations[operation].output.safeParse(result.output);
    if (!output.success) {
      throw new AgentError('failed', 'The agent gave an answer that this version cannot read');
    }
    return output.data as OperationOutput<N>;
  }
}
