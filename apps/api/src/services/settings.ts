import type { Db } from '@lavalink-manager/db';
import type { z } from 'zod';

export class Settings {
  constructor(private readonly db: Db) {}

  async get<T extends z.ZodType>(
    key: string,
    schema: T,
    fallback: z.infer<T>,
  ): Promise<z.infer<T>> {
    const row = await this.db
      .selectFrom('settings')
      .select('value')
      .where('key', '=', key)
      .executeTakeFirst();
    return row ? schema.parse(JSON.parse(row.value)) : fallback;
  }

  async set(db: Db, key: string, value: unknown): Promise<void> {
    const row = { value: JSON.stringify(value), updated_at: Date.now() };
    await db
      .insertInto('settings')
      .values({ key, ...row })
      .onConflict((conflict) => conflict.column('key').doUpdateSet(row))
      .execute();
  }
}

/**
 * Makes transactions that use the same name run one after another, on both databases. The row stays
 * locked until the transaction ends.
 */
export async function serialise(trx: Db, name: string): Promise<void> {
  const row = { value: 'null', updated_at: Date.now() };
  await trx
    .insertInto('settings')
    .values({ key: `lock.${name}`, ...row })
    .onConflict((conflict) => conflict.column('key').doUpdateSet(row))
    .execute();
}
