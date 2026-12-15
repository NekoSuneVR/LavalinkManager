import { timingSafeEqual } from 'node:crypto';

import { hashPassword, hashToken, normaliseCode, randomCode } from '@lavalink-manager/crypto';
import { type Db, newId } from '@lavalink-manager/db';
import { OWNER_ROLE_ID, setupSchema, setupStatusSchema } from '@lavalink-manager/shared';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { ApiError, conflict } from '../errors.js';
import { cookiesFor, setCookie } from '../plugins/auth.js';
import { SESSION_COOKIE_SECONDS } from './auth.js';
import { noContent, perMinute } from './common.js';

const codeHashes = new WeakMap<Context, string>();

const hasUsers = async (db: Db) =>
  (await db.selectFrom('users').select('id').limit(1).executeTakeFirst()) !== undefined;

/** Returns a one-time code if no account exists yet. Only someone who can read the log has it. */
export async function prepareSetup(context: Context): Promise<string | null> {
  if (await hasUsers(context.db)) return null;
  const code = randomCode(4);
  codeHashes.set(context, hashToken(normaliseCode(code)));
  return code;
}

export function setupRoutes(app: App, context: Context, signInLimit: number): void {
  const { db, audit, access, sessions } = context;

  app.get(
    '/setup',
    {
      config: { auth: 'none' },
      schema: { tags: ['Setup'], response: { 200: setupStatusSchema } },
    },
    async () => ({ required: !(await hasUsers(db)) }),
  );

  app.post(
    '/setup',
    {
      config: { auth: 'none', ...perMinute(signInLimit) },
      schema: { tags: ['Setup'], body: setupSchema, response: { 204: noContent } },
    },
    async (request, reply) => {
      const { code, username, displayName, password } = request.body;
      const expected = codeHashes.get(context);
      const given = hashToken(normaliseCode(code));
      if (!expected || !timingSafeEqual(Buffer.from(expected), Buffer.from(given))) {
        throw new ApiError(403, 'invalid_setup_code', 'The setup code is not correct');
      }
      const passwordHash = await hashPassword(password);
      const userId = newId();
      await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        if (await hasUsers(trx)) throw conflict('already_set_up', 'Setup is already complete');
        await trx
          .insertInto('users')
          .values({
            id: userId,
            username,
            display_name: displayName,
            password_hash: passwordHash,
            disabled: 0,
            totp_secret_id: null,
            totp_enabled: 0,
            totp_last_step: 0,
            created_at: Date.now(),
            last_login_at: null,
          })
          .execute();
        await trx
          .insertInto('role_assignments')
          .values({
            id: newId(),
            user_id: userId,
            role_id: OWNER_ROLE_ID,
            scope: 'global',
            scope_id: '',
          })
          .execute();
        await audit.record(trx, {
          actor: { type: 'user', id: userId, name: username, ip: request.ip },
          action: 'setup.completed',
          target: { type: 'user', id: userId, name: username },
        });
      });
      codeHashes.delete(context);
      const agent = request.headers['user-agent'] ?? '';
      const token = await sessions.create(userId, request.ip, agent);
      const jar = cookiesFor(context.config.publicUrl);
      setCookie(reply, jar, 'session', token, SESSION_COOKIE_SECONDS);
      return reply.code(204).send(null);
    },
  );
}
