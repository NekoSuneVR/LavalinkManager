import { sql } from '@lavalink-manager/db';
import {
  defaultRetention,
  retentionSchema,
  type SystemInfo,
  systemInfoSchema,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { ApiError } from '../errors.js';
import { actorOf } from '../plugins/auth.js';
import { VERSION } from '../version.js';

export function systemRoutes(app: App, context: Context): void {
  const { db, audit, settings, secrets, keyring } = context;
  const tags = ['System'];

  app.get(
    '/health',
    {
      config: { auth: 'none' },
      schema: { tags, response: { 200: z.object({ status: z.literal('ok') }) } },
    },
    async () => {
      await sql`select 1`.execute(db).catch((error: unknown) => {
        context.logger.error({ err: error }, 'Database is not available');
        throw new ApiError(503, 'database_unavailable', 'The database is not available');
      });
      return { status: 'ok' as const };
    },
  );

  app.get(
    '/system',
    {
      config: { permission: 'system.read' },
      schema: { tags, response: { 200: systemInfoSchema } },
    },
    async (): Promise<SystemInfo> => ({
      version: VERSION,
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      database: context.databaseKind,
      startedAt: context.startedAt,
      memoryBytes: process.memoryUsage.rss(),
      encryption: {
        currentKeyId: keyring.currentKeyId,
        secretsOnOldKeys: await secrets.countOnOldKeys(),
      },
    }),
  );

  app.get(
    '/settings/retention',
    { config: { permission: 'system.read' }, schema: { tags, response: { 200: retentionSchema } } },
    () => settings.get('retention', retentionSchema, defaultRetention),
  );

  app.put(
    '/settings/retention',
    {
      config: { permission: 'system.manage' },
      schema: { tags, body: retentionSchema, response: { 200: retentionSchema } },
    },
    async (request) => {
      const before = await settings.get('retention', retentionSchema, defaultRetention);
      await db.transaction().execute(async (trx) => {
        await settings.set(trx, 'retention', request.body);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'settings.retention-changed',
          details: { before, after: request.body },
        });
      });
      return request.body;
    },
  );
}
