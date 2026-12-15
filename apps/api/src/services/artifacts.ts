import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { addAbortSignal, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { type Db, newId } from '@lavalink-manager/db';
import { MAX_SERVER_JAR_BYTES } from '@lavalink-manager/shared';

import { badRequest, notFound } from '../errors.js';
import { readServerJar, type ServerJar } from '../security/jar.js';
import { openOutbound, type OutboundOptions } from '../security/outbound.js';

const DOWNLOAD_MS = 10 * 60_000;

export interface StoredJar extends ServerJar {
  readonly sha256: string;
  readonly size: number;
}

/** Name to show. The file itself is stored under its checksum, so a name can do no harm. */
export function displayName(name: string): string {
  const clean = name
    .replace(/^.*[\\/]/, '')
    .replace(/[^\w.+ -]/g, '_')
    .slice(-100);
  if (!/.\.jar$/i.test(clean)) throw badRequest('invalid_jar', 'Only .jar files are accepted');
  return clean;
}

/** JAR files that administrators uploaded, or that were downloaded for an instance. */
export class Artifacts {
  constructor(
    private readonly db: Db,
    private readonly folder: string,
    private readonly outbound: OutboundOptions = {},
  ) {}

  path = (sha256: string): string => join(this.folder, `${sha256}.jar`);

  /** Deletes what is left of earlier times. Call once before anything else. */
  async prepare(): Promise<void> {
    const known = await this.db.selectFrom('artifacts').select('sha256').execute();
    await this.dropUnused(known.map(({ sha256 }) => sha256));
    const names = await readdir(this.folder).catch(() => []);
    for (const name of names) {
      if (name.endsWith('.part')) await rm(join(this.folder, name), { force: true });
    }
  }

  /** Writes to disk while receiving, so that a large file does not fill the memory. */
  async receive(stream: Readable, maxBytes: number, expected?: string): Promise<StoredJar> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const temporary = join(this.folder, `${newId()}.part`);
    const hash = createHash('sha256');
    let size = 0;
    try {
      await pipeline(
        stream,
        async function* check(chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            size += chunk.length;
            if (size > maxBytes) {
              throw badRequest(
                'too_large',
                `The file is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB`,
              );
            }
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(temporary, { mode: 0o600, flags: 'wx' }),
      );
      const sha256 = hash.digest('hex');
      if (expected !== undefined && expected !== sha256) {
        throw badRequest(
          'wrong_checksum',
          `The file does not match the checksum you gave. It has ${sha256}.`,
        );
      }
      const jar = await readServerJar(temporary);
      await rename(temporary, this.path(sha256));
      return { ...jar, sha256, size };
    } finally {
      await rm(temporary, { force: true });
    }
  }

  /** Makes sure that a file of a version is here, and downloads it if needed. */
  async obtain(
    releaseId: string,
    name: string,
    signal: AbortSignal,
  ): Promise<{ sha256: string; size: number; java: number | null }> {
    const file = await this.db
      .selectFrom('release_files')
      .selectAll()
      .where('release_id', '=', releaseId)
      .where('name', '=', name)
      .executeTakeFirst();
    if (!file) throw notFound('File');
    const stored = file.artifact_sha256 === null ? null : await this.find(file.artifact_sha256);
    if (stored) return stored;
    if (file.url === null) throw notFound('File');

    const response = await openOutbound(file.url, {
      ...this.outbound,
      timeoutMs: DOWNLOAD_MS,
      maxRedirects: 5,
    });
    if (response.statusCode !== 200) {
      response.destroy();
      throw new Error(`The download of ${name} was answered with ${response.statusCode ?? 0}`);
    }
    const jar = await this.receive(
      addAbortSignal(signal, response),
      MAX_SERVER_JAR_BYTES,
      file.sha256 ?? undefined,
    );
    await this.db.transaction().execute(async (trx) => {
      await this.register(trx, jar);
      await trx
        .updateTable('release_files')
        .set({ artifact_sha256: jar.sha256 })
        .where('id', '=', file.id)
        .execute();
    });
    return jar;
  }

  async find(
    sha256: string,
  ): Promise<{ sha256: string; size: number; java: number | null } | null> {
    const row = await this.db
      .selectFrom('artifacts')
      .select(['sha256', 'size', 'java'])
      .where('sha256', '=', sha256)
      .executeTakeFirst();
    return row ?? null;
  }

  async register(trx: Db, jar: StoredJar): Promise<void> {
    await trx
      .insertInto('artifacts')
      .values({ sha256: jar.sha256, size: jar.size, java: jar.java, created_at: Date.now() })
      .onConflict((c) => c.column('sha256').doNothing())
      .execute();
  }

  /** Deletes the given files if nothing uses them. Call after the transaction. */
  async dropUnused(sha256s: readonly string[]): Promise<void> {
    for (const sha256 of sha256s) {
      await this.db
        .deleteFrom('artifacts')
        .where('sha256', '=', sha256)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('release_files')
                .select('release_files.id')
                .whereRef('release_files.artifact_sha256', '=', 'artifacts.sha256'),
            ),
          ),
        )
        .execute();
      const kept = await this.db
        .selectFrom('artifacts')
        .select('sha256')
        .where('sha256', '=', sha256)
        .executeTakeFirst();
      if (!kept) await rm(this.path(sha256), { force: true });
    }
  }
}
