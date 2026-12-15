import { request } from 'node:http';

import type { OperationOutput } from '@lavalink-manager/shared';
import { z } from 'zod';

type Check = OperationOutput<'lavalink.check'>;

const TIMEOUT_MS = 5000;
const MAX_BYTES = 1024 * 1024;

// From https://lavalink.dev/api/rest and IMPLEMENTATION.md of 3.7.13. Both have these fields.
const infoSchema = z.object({
  sourceManagers: z.array(z.string()).catch([]),
  plugins: z.array(z.object({ name: z.string(), version: z.string() })).catch([]),
});
const statsSchema = z.object({
  players: z.number(),
  playingPlayers: z.number(),
  uptime: z.number(),
  memory: z.object({ used: z.number(), reservable: z.number() }),
  cpu: z.object({ lavalinkLoad: z.number() }),
});

interface Answer {
  readonly status: number;
  readonly text: string;
}

function get(host: string, port: number, path: string, password: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host,
        port,
        path,
        headers: { authorization: password },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) response.destroy(new Error('Too much data'));
          else chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString() });
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

const nothing = { version: null, sources: [], plugins: [], stats: null };

/** Asks the server at the first of these addresses that can be reached. */
export async function checkLavalink(
  addresses: readonly string[],
  port: number,
  api: 'v4' | 'v3' | null,
  password: string,
): Promise<Check> {
  let state: 'refused' | 'no-answer' = 'no-answer';
  for (const address of addresses) {
    let version: Answer;
    try {
      version = await get(address, port, '/version', password);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // Something is there, but it does not listen, or not yet.
      if (code === 'ECONNREFUSED' || code === 'ECONNRESET') state = 'refused';
      continue;
    }
    if (version.status === 401 || version.status === 403) {
      return { state: 'unauthorised', ...nothing };
    }
    const read = async <T extends z.ZodType>(path: string, schema: T) => {
      try {
        const answer = await get(address, port, path, password);
        return answer.status === 200 ? schema.parse(JSON.parse(answer.text)) : null;
      } catch {
        // It answered before, so this part is only shown as unavailable.
        return null;
      }
    };
    const info = api && (await read(`/${api}/info`, infoSchema));
    const stats = api && (await read(`/${api}/stats`, statsSchema));
    return {
      state: 'answers',
      version: version.status === 200 ? version.text.trim().slice(0, 200) : null,
      sources: (info?.sourceManagers ?? []).slice(0, 200).map((name) => name.slice(0, 64)),
      plugins: (info?.plugins ?? []).slice(0, 200).map((plugin) => ({
        name: plugin.name.slice(0, 200),
        version: plugin.version.slice(0, 200),
      })),
      stats: stats && {
        players: stats.players,
        playingPlayers: stats.playingPlayers,
        uptimeMs: stats.uptime,
        memoryUsed: stats.memory.used,
        memoryLimit: stats.memory.reservable,
        cpuLoad: stats.cpu.lavalinkLoad,
      },
    };
  }
  return { state, ...nothing };
}
