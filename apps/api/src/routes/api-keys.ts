import { hashToken, maskHint, randomToken } from '@lavalink-manager/crypto';
import { newId } from '@lavalink-manager/db';
import {
  type ApiKey,
  apiKeySchema,
  createApiKeySchema,
  createdApiKeySchema,
  sessionOnlyPermissions,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { badRequest, notFound } from '../errors.js';
import { actorOf, principalOf } from '../plugins/auth.js';
import { can, parsePermissions } from '../services/access.js';
import { API_KEY_PREFIX } from '../services/sessions.js';
import { idParams, noContent } from './common.js';

export function apiKeyRoutes(app: App, context: Context): void {
  const { db, audit, access, events } = context;
  const tags = ['API keys'];
  const guard = { permission: 'api-keys.manage', auth: 'session', fresh: true } as const;

  /** People who manage users see all keys. Everyone else sees their own. */
  const list = async (userId: string | null): Promise<ApiKey[]> => {
    let query = db
      .selectFrom('api_keys')
      .innerJoin('users', 'users.id', 'api_keys.user_id')
      .selectAll('api_keys')
      .select('users.username');
    if (userId !== null) query = query.where('user_id', '=', userId);
    const rows = await query.orderBy('api_keys.id', 'desc').execute();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      hint: row.hint,
      userId: row.user_id,
      username: row.username,
      permissions: parsePermissions(row.permissions),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
    }));
  };

  app.get(
    '/api-keys',
    {
      config: { permission: 'api-keys.manage', auth: 'session' },
      schema: { tags, response: { 200: z.array(apiKeySchema) } },
    },
    (request) => {
      const principal = principalOf(request);
      return list(can(principal, 'users.manage') ? null : principal.userId);
    },
  );

  app.post(
    '/api-keys',
    {
      config: guard,
      schema: { tags, body: createApiKeySchema, response: { 201: createdApiKeySchema } },
    },
    async (request, reply) => {
      const principal = principalOf(request);
      const { name, expiresInDays } = request.body;
      const permissions = [...new Set(request.body.permissions)];
      const unusable = permissions.filter((p) => sessionOnlyPermissions.includes(p));
      if (unusable.length > 0) {
        throw badRequest(
          'permission_needs_session',
          `API keys cannot have these permissions: ${unusable.join(', ')}`,
        );
      }
      access.assertCovers(
        principal,
        permissions,
        'An API key cannot have permissions that you do not have',
      );
      const token = `${API_KEY_PREFIX}${randomToken()}`;
      const now = Date.now();
      const key: ApiKey = {
        id: newId(),
        name,
        hint: maskHint(token),
        userId: principal.userId,
        username: principal.name,
        permissions,
        createdAt: now,
        expiresAt: expiresInDays === null ? null : now + expiresInDays * 86_400_000,
        lastUsedAt: null,
      };
      await db.transaction().execute(async (trx) => {
        await trx
          .insertInto('api_keys')
          .values({
            id: key.id,
            name,
            token_hash: hashToken(token),
            hint: key.hint,
            user_id: key.userId,
            permissions: JSON.stringify(permissions),
            created_at: now,
            expires_at: key.expiresAt,
            last_used_at: null,
          })
          .execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'api-key.created',
          target: { type: 'api-key', id: key.id, name },
          details: { permissions, expiresAt: key.expiresAt },
        });
      });
      return reply.code(201).send({ key, token });
    },
  );

  app.delete(
    '/api-keys/:id',
    {
      // Revoking must stay quick when a key has leaked, so it does not ask for the password.
      config: { permission: 'api-keys.manage', auth: 'session' },
      schema: { tags, params: idParams, response: { 204: noContent } },
    },
    async (request, reply) => {
      const principal = principalOf(request);
      const keys = await list(can(principal, 'users.manage') ? null : principal.userId);
      const key = keys.find((item) => item.id === request.params.id);
      if (!key) throw notFound('API key');
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('api_keys').where('id', '=', key.id).execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'api-key.revoked',
          target: { type: 'api-key', id: key.id, name: key.name },
        });
      });
      events.emit('accessChanged');
      return reply.code(204).send(null);
    },
  );
}
