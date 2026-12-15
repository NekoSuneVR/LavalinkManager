import {
  type OperationName,
  operationResultSchema,
  operations,
  type OperationResult,
  type ToAgent,
} from '@lavalink-manager/shared';
import type { Logger } from 'pino';
import { z } from 'zod';

import type { Docker } from './docker.js';
import { OperationError } from './errors.js';
import { downloadedImagesSchema, handlers, type OperationContext } from './operations.js';
import { JsonFile } from './storage.js';

type Command = Extract<ToAgent, { type: 'command' }>['payload'];
const KEPT_RESULTS = 500;

const journalSchema = z.array(
  z.object({ operationId: z.string(), operation: z.string(), result: operationResultSchema }),
);

/** These look at what is there each time, so a result from earlier could only be wrong. */
const notKept = new Set<OperationName>([
  'host.report',
  'resources.list',
  'image.resolve',
  'container.inspect',
  'lavalink.check',
  'port.check',
  'volume.create',
]);

export interface Link {
  result(operationId: string, result: OperationResult): void;
  progress(operationId: string, percent: number, message: string): void;
  sendReport(): Promise<void>;
}

const failure = (error: OperationError): OperationResult => ({
  ok: false,
  code: error.code,
  message: error.message.slice(0, 1000),
});

/**
 * Runs commands and remembers how they ended, also across restarts. After an interruption the
 * manager repeats a command, and gets the first result instead of a second run.
 */
export class Runner {
  /** The connection of this moment. Commands go on while there is none. */
  link: Link | null = null;
  readonly #running = new Map<string, AbortController>();
  readonly #journal: JsonFile<typeof journalSchema>;
  readonly #images: JsonFile<typeof downloadedImagesSchema>;
  #results: z.output<typeof journalSchema> | null = null;

  constructor(
    private readonly docker: Docker,
    private readonly managerId: string,
    dataFolder: string,
    private readonly logger: Logger,
    private readonly download: OperationContext['download'],
    /** Added to everything that is created. Tests mark their own resources with it. */
    private readonly extraLabels: Readonly<Record<string, string>> = {},
  ) {
    this.#journal = new JsonFile(dataFolder, 'results.json', journalSchema);
    this.#images = new JsonFile(dataFolder, 'images.json', downloadedImagesSchema);
  }

  cancel(operationId: string): void {
    const reason = new OperationError('cancelled', 'The operation was cancelled');
    this.#running.get(operationId)?.abort(reason);
  }

  async handle(command: Command): Promise<void> {
    const { operationId } = command;
    // Already busy with it. The result follows on the new connection.
    if (this.#running.has(operationId)) return;
    const controller = new AbortController();
    this.#running.set(operationId, controller);
    let result: OperationResult;
    try {
      result = await this.#once(command, controller);
    } finally {
      this.#running.delete(operationId);
    }
    this.link?.result(operationId, result);
  }

  async #once(command: Command, controller: AbortController): Promise<OperationResult> {
    const { operationId, operation } = command;
    const earlier = (await this.#known()).find((item) => item.operationId === operationId);
    if (earlier) {
      return earlier.operation === operation
        ? earlier.result
        : failure(new OperationError('invalid', 'This ID belongs to another operation'));
    }
    const result = await this.#execute(command, controller);
    // A failure is not kept. Every operation can be repeated safely, and the cause may be gone.
    if (result.ok && !notKept.has(operation)) {
      const known = await this.#known();
      this.#results = [...known, { operationId, operation, result }].slice(-KEPT_RESULTS);
      // Saved before it is sent, so that the manager never knows more than the agent.
      await this.#journal.write(this.#results);
    }
    return result;
  }

  async #known() {
    if (!this.#results) {
      const saved = (await this.#journal.read()) ?? [];
      // Another command may have loaded, and added to, the list in the meantime.
      this.#results ??= saved;
    }
    return this.#results;
  }

  async #execute(command: Command, controller: AbortController): Promise<OperationResult> {
    const { operationId, operation, timeoutMs } = command;
    const input = operations[operation].input.safeParse(command.input);
    if (!input.success) {
      return failure(new OperationError('invalid', z.prettifyError(input.error)));
    }
    const context: OperationContext = {
      docker: this.docker,
      managerId: this.managerId,
      extraLabels: this.extraLabels,
      operationId,
      images: this.#images,
      download: this.download,
      signal: controller.signal,
      progress: (percent, message) => this.link?.progress(operationId, percent, message),
      sendReport: async () => {
        await this.link?.sendReport();
      },
    };
    // The input was checked with the schema that belongs to this handler.
    const handler = handlers[operation] as (
      input: unknown,
      context: OperationContext,
    ) => Promise<unknown>;

    const timer = setTimeout(() => {
      controller.abort(new OperationError('timeout', 'The operation took too long'));
    }, timeoutMs);
    const startedAt = Date.now();
    let result: OperationResult;
    try {
      result = { ok: true, output: await handler(input.data, context) };
    } catch (error) {
      const cause: unknown = controller.signal.aborted ? controller.signal.reason : error;
      if (cause instanceof OperationError) {
        result = failure(cause);
      } else {
        this.logger.error({ err: cause, operation, operationId }, 'Unexpected problem');
        result = failure(new OperationError('failed', 'Unexpected problem. See the agent log.'));
      }
    } finally {
      clearTimeout(timer);
    }

    // Never the input, which can contain passwords.
    const entry = { operation, operationId, ms: Date.now() - startedAt };
    if (!result.ok) {
      this.logger.warn({ ...entry, code: result.code, reason: result.message }, 'Operation failed');
    } else if (!notKept.has(operation)) {
      this.logger.info(entry, 'Operation finished');
    }
    return result;
  }
}
