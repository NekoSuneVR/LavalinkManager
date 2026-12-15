import type { Db } from '@lavalink-manager/db';
import { defaultRetention, retentionSchema } from '@lavalink-manager/shared';
import { z } from 'zod';

import type { JobContext } from './jobs.js';
import type { Settings } from './settings.js';

const DAY = 86_400_000;
const BATCH = 500;

/** Deletes in small batches, so that other requests are not blocked for long. */
async function deleteInBatches(deleteBatch: () => Promise<bigint>, signal: AbortSignal) {
  let total = 0;
  for (;;) {
    signal.throwIfAborted();
    const deleted = Number(await deleteBatch());
    total += deleted;
    if (deleted < BATCH) return total;
  }
}

export const pruneJob = (db: Db, settings: Settings) => ({
  type: 'system.prune',
  payload: z.object({}),
  maxAttempts: 3,
  async run({ signal, progress }: JobContext) {
    const retention = await settings.get('retention', retentionSchema, defaultRetention);
    const now = Date.now();

    const expired = [
      await db
        .deleteFrom('enrolment_tokens')
        .where('expires_at', '<', now - DAY)
        .executeTakeFirst(),
      await db.deleteFrom('sessions').where('expires_at', '<=', now).executeTakeFirst(),
      await db.deleteFrom('auth_flows').where('expires_at', '<=', now).executeTakeFirst(),
      await db
        .deleteFrom('idempotency_keys')
        .where('created_at', '<', now - DAY)
        .executeTakeFirst(),
    ];
    await progress(30);

    const audit = await deleteInBatches(async () => {
      const result = await db
        .deleteFrom('audit_log')
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('audit_log')
            .select('id')
            .where('at', '<', now - retention.auditDays * DAY)
            .limit(BATCH),
        )
        .executeTakeFirst();
      return result.numDeletedRows;
    }, signal);
    await progress(60);

    const jobs = await deleteInBatches(async () => {
      const result = await db
        .deleteFrom('jobs')
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('jobs')
            .select('id')
            .where('finished_at', '<', now - retention.jobDays * DAY)
            .where('state', 'not in', ['queued', 'running'])
            .limit(BATCH),
        )
        .executeTakeFirst();
      return result.numDeletedRows;
    }, signal);

    const temporary = expired.reduce((sum, result) => sum + Number(result.numDeletedRows), 0);
    await progress(
      100,
      `Deleted ${audit} audit entries, ${jobs} jobs and ${temporary} expired records`,
    );
  },
});
