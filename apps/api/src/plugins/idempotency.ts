import { createHash } from 'node:crypto';

import fp from 'fastify-plugin';

import type { Context } from '../context.js';
import { ApiError, badRequest, conflict } from '../errors.js';
import { principalOf } from './auth.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Accepts an `Idempotency-Key` header. Never use it where the response contains a secret. */
    idempotent?: boolean;
  }
  interface FastifyRequest {
    idempotencyId: string | null;
  }
}

/** A first request that never finished, for example because of a crash, blocks the key this long. */
const ABANDONED_MS = 5 * 60_000;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export const idempotencyPlugin = fp<{ context: Context }>(
  (app, { context: { db } }) => {
    app.decorateRequest('idempotencyId', null);

    app.addHook('preHandler', async (request, reply) => {
      const key = request.headers['idempotency-key'];
      if (!request.routeOptions.config.idempotent || key === undefined) return;
      if (typeof key !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(key)) {
        throw badRequest('invalid_idempotency_key', 'Use 1 to 200 visible characters');
      }
      const { userId } = principalOf(request);
      const id = sha256(`${userId}\n${request.method}\n${request.routeOptions.url ?? ''}\n${key}`);
      const requestHash = sha256(`${request.url}\n${JSON.stringify(request.body)}`);
      const now = Date.now();

      await db
        .deleteFrom('idempotency_keys')
        .where('id', '=', id)
        .where('status', 'is', null)
        .where('created_at', '<', now - ABANDONED_MS)
        .execute();
      const inserted = await db
        .insertInto('idempotency_keys')
        .values({ id, request_hash: requestHash, status: null, body: null, created_at: now })
        .onConflict((c) => c.column('id').doNothing())
        .executeTakeFirst();
      if (inserted.numInsertedOrUpdatedRows === 1n) {
        request.idempotencyId = id;
        return;
      }

      const earlier = await db
        .selectFrom('idempotency_keys')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      if (earlier && earlier.request_hash !== requestHash) {
        throw new ApiError(
          422,
          'idempotency_key_reused',
          'This Idempotency-Key was used for a different request',
        );
      }
      if (!earlier || earlier.status === null) {
        throw conflict('request_in_progress', 'The first request with this key is still running');
      }
      return reply
        .code(earlier.status)
        .header('idempotency-replayed', 'true')
        .type('application/json')
        .serializer((body: string) => body)
        .send(earlier.body ?? '');
    });

    app.addHook('onSend', async (request, reply, payload) => {
      const id = request.idempotencyId;
      if (id === null) return;
      request.idempotencyId = null;
      if (reply.statusCode < 400 && typeof payload === 'string') {
        await db
          .updateTable('idempotency_keys')
          .set({ status: reply.statusCode, body: payload })
          .where('id', '=', id)
          .execute();
      } else {
        // A failed request changed nothing, so the same key may be tried again.
        await db.deleteFrom('idempotency_keys').where('id', '=', id).execute();
      }
    });
  },
  { name: 'idempotency', dependencies: ['auth'] },
);
