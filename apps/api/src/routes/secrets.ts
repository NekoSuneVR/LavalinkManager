import { createSecretSchema, replaceSecretSchema, secretSchema } from '@lavalink-manager/shared';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { actorOf } from '../plugins/auth.js';
import { idParams } from './common.js';

export function secretRoutes(app: App, context: Context): void {
  const { db, audit, secrets } = context;
  const tags = ['Secrets'];
  const guard = { permission: 'secrets.manage', fresh: true } as const;

  app.get(
    '/secrets',
    {
      config: { permission: 'secrets.read' },
      schema: { tags, response: { 200: z.array(secretSchema) } },
    },
    () => secrets.list(),
  );

  app.post(
    '/secrets',
    {
      config: { ...guard, idempotent: true },
      schema: { tags, body: createSecretSchema, response: { 201: secretSchema } },
    },
    async (request, reply) => {
      const { name, value } = request.body;
      const secret = await db.transaction().execute(async (trx) => {
        const id = await secrets.create(trx, name, 'general', value);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'secret.created',
          target: { type: 'secret', id, name },
        });
        return secrets.get(id, trx);
      });
      return reply.code(201).send(secret);
    },
  );

  app.put(
    '/secrets/:id',
    {
      config: guard,
      schema: {
        tags,
        params: idParams,
        body: replaceSecretSchema,
        response: { 200: secretSchema },
      },
    },
    (request) =>
      db.transaction().execute(async (trx) => {
        const secret = await secrets.get(request.params.id, trx);
        await secrets.replace(trx, secret.id, request.body.value);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'secret.replaced',
          target: { type: 'secret', id: secret.id, name: secret.name },
        });
        return secrets.get(secret.id, trx);
      }),
  );

  app.post(
    '/secrets/:id/revoke',
    { config: guard, schema: { tags, params: idParams, response: { 200: secretSchema } } },
    (request) =>
      db.transaction().execute(async (trx) => {
        const secret = await secrets.get(request.params.id, trx);
        await secrets.revoke(trx, secret.id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'secret.revoked',
          target: { type: 'secret', id: secret.id, name: secret.name },
        });
        return secrets.get(secret.id, trx);
      }),
  );

  app.post(
    '/secrets/rewrap',
    {
      config: { permission: 'encryption.manage', fresh: true },
      schema: {
        tags,
        summary: 'Move all secrets to the current master key',
        response: { 200: z.object({ moved: z.number().int() }) },
      },
    },
    async (request) => {
      const moved = await secrets.rewrapAll();
      await audit.record(db, {
        actor: actorOf(request),
        action: 'encryption.secrets-rewrapped',
        details: { moved, masterKeyId: context.keyring.currentKeyId },
      });
      return { moved };
    },
  );
}
