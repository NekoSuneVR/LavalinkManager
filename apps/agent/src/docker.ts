import { type IncomingMessage, request } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { AgentErrorCode } from '@lavalink-manager/shared';
import { z } from 'zod';

import { OperationError } from './errors.js';

/** Range that docs/research/docker-engine-api.md describes. */
const LOWEST = 44;
const HIGHEST = 57;
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

const versionSchema = z.object({
  Version: z.string(),
  ApiVersion: z.string().regex(/^1\.\d+$/),
  MinAPIVersion: z.string().regex(/^1\.\d+$/),
  Os: z.string(),
  Arch: z.string(),
  KernelVersion: z.string().optional(),
});
export interface Engine {
  readonly version: string;
  readonly apiVersion: string;
  /** As Go names it: `amd64`, `arm64`, `arm`. */
  readonly architecture: string;
  readonly kernel: string | null;
}

export class UnsupportedEngine extends Error {}

interface Options {
  readonly query?: Record<string, string>;
  readonly body?: unknown;
  /** A tar archive, sent instead of `body`. */
  readonly archive?: AsyncIterable<Buffer>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

const unavailable: Record<string, string> = {
  ENOENT: 'The Docker socket does not exist. Is Docker running, and is the socket mounted?',
  ECONNREFUSED: 'Docker is not running',
  EACCES: 'The agent may not use the Docker socket',
  EPERM: 'The agent may not use the Docker socket',
};

const errorCodes: Record<number, AgentErrorCode> = {
  400: 'invalid',
  404: 'not_found',
  409: 'conflict',
};

const minor = (version: string) => Number(version.split('.')[1]);

async function readText(response: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) throw new OperationError('failed', 'Docker sent too much data');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

function toError(status: number, text: string): OperationError {
  let message = `Docker answered with status ${status}`;
  try {
    const parsed = z.object({ message: z.string() }).safeParse(JSON.parse(text));
    if (parsed.success) ({ message } = parsed.data);
  } catch {
    // Not JSON. The status has to be enough.
  }
  if (/port is already allocated|address already in use|ports are not available/i.test(message)) {
    return new OperationError('port_in_use', message);
  }
  return new OperationError(errorCodes[status] ?? 'failed', message);
}

/** The few calls that the agent needs. Talks to the engine over its local socket only. */
export class Docker {
  #engine: Engine | null = null;

  constructor(private readonly socketPath: string) {}

  #send(method: string, path: string, options: Options): Promise<IncomingMessage> {
    const { query, body, archive, signal, timeoutMs = 30_000 } = options;
    const search = query ? `?${new URLSearchParams(query).toString()}` : '';
    const timeout = timeoutMs === Infinity ? [] : [AbortSignal.timeout(timeoutMs)];
    const combined = AbortSignal.any([...timeout, ...(signal ? [signal] : [])]);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    /** Why the archive could not be finished. Docker only sees that the connection ends. */
    let problem: unknown;
    async function* watched(chunks: AsyncIterable<Buffer>) {
      try {
        yield* chunks;
      } catch (error) {
        problem = error;
        throw error;
      }
    }
    return new Promise((resolve, reject) => {
      const outgoing = request(
        {
          socketPath: this.socketPath,
          method,
          path: `${path}${search}`,
          signal: combined,
          headers: {
            host: 'docker',
            ...(archive ? { 'content-type': 'application/x-tar' } : {}),
            ...(payload === undefined
              ? {}
              : {
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(payload),
                }),
          },
        },
        resolve,
      );
      outgoing.on('error', (error: NodeJS.ErrnoException) => {
        // After a restart, Docker can be a different version.
        this.#engine = null;
        if (signal?.aborted) reject(error);
        else if (problem instanceof Error) reject(problem);
        else if (combined.aborted) reject(new OperationError('timeout', 'Docker did not answer'));
        else {
          const reason = unavailable[error.code ?? ''] ?? 'The connection to Docker was lost';
          reject(new OperationError('docker_unavailable', reason));
        }
      });
      if (archive) {
        // A problem also ends the request, and so reaches the handler above.
        pipeline(Readable.from(watched(archive)), outgoing).catch(() => undefined);
      } else outgoing.end(payload);
    });
  }

  /** Asks for the version once, and again after the connection was lost. */
  async engine(): Promise<Engine> {
    if (this.#engine) return this.#engine;
    const response = await this.#send('GET', '/version', {});
    const text = await readText(response);
    if (response.statusCode !== 200) throw toError(response.statusCode ?? 0, text);
    const found = versionSchema.parse(JSON.parse(text));
    if (found.Os !== 'linux') {
      throw new UnsupportedEngine(`Docker runs ${found.Os} containers here. Only Linux works.`);
    }
    const chosen = Math.min(HIGHEST, minor(found.ApiVersion));
    if (chosen < LOWEST) {
      throw new UnsupportedEngine(
        `Docker ${found.Version} is too old. Version 25.0 or newer is needed.`,
      );
    }
    if (chosen < minor(found.MinAPIVersion)) {
      throw new UnsupportedEngine(
        `Docker ${found.Version} needs API ${found.MinAPIVersion}, which this agent does not know. Update the agent.`,
      );
    }
    this.#engine = {
      version: found.Version,
      apiVersion: `1.${chosen}`,
      architecture: found.Arch,
      kernel: found.KernelVersion ?? null,
    };
    return this.#engine;
  }

  async #request(method: string, path: string, options: Options): Promise<IncomingMessage> {
    let engine: Engine;
    try {
      engine = await this.engine();
    } catch (error) {
      if (!(error instanceof UnsupportedEngine)) throw error;
      throw new OperationError('docker_unavailable', error.message);
    }
    const response = await this.#send(method, `/v${engine.apiVersion}${path}`, options);
    const status = response.statusCode ?? 0;
    // 304: already started or stopped.
    if ((status >= 200 && status < 300) || status === 304) return response;
    throw toError(status, await readText(response));
  }

  async get<T extends z.ZodType>(
    schema: T,
    path: string,
    options: Options = {},
  ): Promise<z.output<T>> {
    return schema.parse(JSON.parse(await readText(await this.#request('GET', path, options))));
  }

  async post<T extends z.ZodType>(
    schema: T,
    path: string,
    options: Options = {},
  ): Promise<z.output<T>> {
    return schema.parse(JSON.parse(await readText(await this.#request('POST', path, options))));
  }

  /** For calls without a useful answer. */
  async run(method: 'POST' | 'PUT' | 'DELETE', path: string, options: Options = {}): Promise<void> {
    await readText(await this.#request(method, path, options));
  }

  /** Reads an answer that arrives as one JSON object per line. */
  async *lines(path: string, options: Options): AsyncGenerator {
    const response = await this.#request('POST', path, { timeoutMs: Infinity, ...options });
    let rest = '';
    response.setEncoding('utf8');
    for await (const chunk of response as AsyncIterable<string>) {
      const parts = (rest + chunk).split('\n');
      rest = parts.pop() ?? '';
      if (rest.length > 1024 * 1024) throw new OperationError('failed', 'Docker sent a bad answer');
      for (const line of parts) if (line.trim()) yield JSON.parse(line);
    }
    if (rest.trim()) yield JSON.parse(rest);
  }
}
