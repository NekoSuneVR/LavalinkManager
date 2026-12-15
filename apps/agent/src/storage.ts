import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { z } from 'zod';

const isMissing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** One small JSON file that only this user can read. Replaced as a whole, so never half written. */
export class JsonFile<T extends z.ZodType> {
  readonly path: string;
  #writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly folder: string,
    name: string,
    private readonly schema: T,
  ) {
    this.path = join(folder, name);
  }

  async read(): Promise<z.output<T> | null> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    return this.schema.parse(JSON.parse(text));
  }

  /** Writes wait for each other, so the last one wins. */
  write(value: z.input<T>): Promise<void> {
    const text = JSON.stringify(value);
    const next = this.#writing.then(async () => {
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      const temporary = `${this.path}.${randomUUID()}`;
      await writeFile(temporary, text, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, this.path);
    });
    this.#writing = next.catch(() => undefined);
    return next;
  }
}

export async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}
