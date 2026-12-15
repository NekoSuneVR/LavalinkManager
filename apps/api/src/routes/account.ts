import {
  generateTotpSecret,
  hashPassword,
  hashToken,
  normaliseCode,
  randomCode,
  totpUri,
  verifyPassword,
  verifyTotp,
} from '@lavalink-manager/crypto';
import { type Db, newId } from '@lavalink-manager/db';
import {
  changePasswordSchema,
  identitySchema,
  recoveryCodesSchema,
  sessionSchema,
  twoFactorEnableSchema,
  twoFactorSetupSchema,
  updateProfileSchema,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { ApiError, badRequest, conflict, notFound } from '../errors.js';
import { actorOf, principalOf } from '../plugins/auth.js';
import { idParams, noContent, perMinute } from './common.js';

const RECOVERY_CODES = 10;

async function replaceRecoveryCodes(trx: Db, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, () => randomCode(2));
  await trx.deleteFrom('recovery_codes').where('user_id', '=', userId).execute();
  await trx
    .insertInto('recovery_codes')
    .values(
      codes.map((code) => ({
        id: newId(),
        user_id: userId,
        code_hash: hashToken(normaliseCode(code)),
      })),
    )
    .execute();
  return codes;
}

/** Turns two-factor off and deletes everything that belongs to it. */
export async function removeTwoFactor(trx: Db, userId: string): Promise<void> {
  const user = await trx
    .selectFrom('users')
    .select('totp_secret_id')
    .where('id', '=', userId)
    .executeTakeFirst();
  await trx
    .updateTable('users')
    .set({ totp_enabled: 0, totp_secret_id: null, totp_last_step: 0 })
    .where('id', '=', userId)
    .execute();
  await trx.deleteFrom('recovery_codes').where('user_id', '=', userId).execute();
  if (user?.totp_secret_id) {
    await trx.deleteFrom('secrets').where('id', '=', user.totp_secret_id).execute();
  }
}

export function accountRoutes(app: App, context: Context, signInLimit: number): void {
  const { db, audit, sessions, secrets, events } = context;
  const tags = ['Account'];
  const session = { auth: 'session' } as const;
  const fresh = { auth: 'session', fresh: true } as const;

  const currentUser = (request: Parameters<typeof principalOf>[0]) =>
    db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', principalOf(request).userId)
      .executeTakeFirstOrThrow();

  app.patch(
    '/account',
    { config: session, schema: { tags, body: updateProfileSchema, response: { 204: noContent } } },
    async (request, reply) => {
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('users')
          .set({ display_name: request.body.displayName })
          .where('id', '=', principalOf(request).userId)
          .execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'account.profile-changed',
          details: { displayName: request.body.displayName },
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/account/password',
    {
      config: { ...session, ...perMinute(signInLimit) },
      schema: { tags, body: changePasswordSchema, response: { 204: noContent } },
    },
    async (request, reply) => {
      const principal = principalOf(request);
      const user = await currentUser(request);
      const { currentPassword, newPassword } = request.body;
      if (!user.password_hash || !(await verifyPassword(currentPassword, user.password_hash))) {
        throw new ApiError(403, 'invalid_credentials', 'The current password is not correct');
      }
      const passwordHash = await hashPassword(newPassword);
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('users')
          .set({ password_hash: passwordHash })
          .where('id', '=', user.id)
          .execute();
        await sessions.revokeAll(trx, user.id, principal.credentialId);
        await audit.record(trx, { actor: actorOf(request), action: 'account.password-changed' });
      });
      events.emit('accessChanged');
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/account/two-factor/setup',
    { config: fresh, schema: { tags, response: { 200: twoFactorSetupSchema } } },
    async (request) => {
      const user = await currentUser(request);
      if (user.totp_enabled === 1) {
        throw conflict('two_factor_enabled', 'Two-factor is already turned on');
      }
      const secret = generateTotpSecret();
      await db.transaction().execute(async (trx) => {
        await removeTwoFactor(trx, user.id);
        const id = await secrets.create(trx, `Two-factor for ${user.id}`, 'totp', secret);
        await trx
          .updateTable('users')
          .set({ totp_secret_id: id })
          .where('id', '=', user.id)
          .execute();
      });
      return { secret, uri: totpUri(secret, user.username, 'Lavalink Manager') };
    },
  );

  app.post(
    '/account/two-factor/enable',
    {
      config: { ...fresh, ...perMinute(signInLimit) },
      schema: { tags, body: twoFactorEnableSchema, response: { 200: recoveryCodesSchema } },
    },
    async (request) => {
      const user = await currentUser(request);
      if (user.totp_enabled === 1 || user.totp_secret_id === null) {
        throw conflict('two_factor_not_started', 'Start the two-factor setup first');
      }
      const secret = await secrets.read(user.totp_secret_id);
      const code = request.body.code.replace(/\s/g, '');
      const step = verifyTotp(secret, code, Date.now(), 0);
      if (step === null) {
        throw badRequest('invalid_code', 'The code is not correct. Check the time on your phone.');
      }
      const recoveryCodes = await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('users')
          .set({ totp_enabled: 1, totp_last_step: step })
          .where('id', '=', user.id)
          .execute();
        await audit.record(trx, { actor: actorOf(request), action: 'account.two-factor-enabled' });
        return replaceRecoveryCodes(trx, user.id);
      });
      return { recoveryCodes };
    },
  );

  app.post(
    '/account/two-factor/recovery-codes',
    { config: fresh, schema: { tags, response: { 200: recoveryCodesSchema } } },
    async (request) => {
      const user = await currentUser(request);
      if (user.totp_enabled !== 1) {
        throw conflict('two_factor_disabled', 'Two-factor is not turned on');
      }
      const recoveryCodes = await db.transaction().execute(async (trx) => {
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'account.recovery-codes-replaced',
        });
        return replaceRecoveryCodes(trx, user.id);
      });
      return { recoveryCodes };
    },
  );

  app.delete(
    '/account/two-factor',
    { config: fresh, schema: { tags, response: { 204: noContent } } },
    async (request, reply) => {
      await db.transaction().execute(async (trx) => {
        await removeTwoFactor(trx, principalOf(request).userId);
        await audit.record(trx, { actor: actorOf(request), action: 'account.two-factor-disabled' });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/account/sessions',
    { config: session, schema: { tags, response: { 200: z.array(sessionSchema) } } },
    async (request) => {
      const principal = principalOf(request);
      const rows = await db
        .selectFrom('sessions')
        .selectAll()
        .where('user_id', '=', principal.userId)
        .where('expires_at', '>', Date.now())
        .orderBy('last_used_at', 'desc')
        .execute();
      return rows.map((row) => ({
        id: row.id,
        current: row.id === principal.credentialId,
        userAgent: row.user_agent,
        ip: row.ip,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        expiresAt: row.expires_at,
      }));
    },
  );

  app.delete(
    '/account/sessions/:id',
    { config: session, schema: { tags, params: idParams, response: { 204: noContent } } },
    async (request, reply) => {
      const revoked = await sessions.revoke(principalOf(request).userId, request.params.id);
      if (!revoked) throw notFound('Session');
      await audit.record(db, { actor: actorOf(request), action: 'account.session-ended' });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/account/identities',
    { config: session, schema: { tags, response: { 200: z.array(identitySchema) } } },
    async (request) => {
      const rows = await db
        .selectFrom('user_identities')
        .innerJoin('auth_providers', 'auth_providers.id', 'user_identities.provider_id')
        .select([
          'user_identities.id',
          'user_identities.label',
          'user_identities.created_at as createdAt',
          'auth_providers.id as providerId',
          'auth_providers.name as providerName',
        ])
        .where('user_id', '=', principalOf(request).userId)
        .execute();
      return rows;
    },
  );

  app.delete(
    '/account/identities/:id',
    { config: fresh, schema: { tags, params: idParams, response: { 204: noContent } } },
    async (request, reply) => {
      await db.transaction().execute(async (trx) => {
        const { userId } = principalOf(request);
        const identities = await trx
          .selectFrom('user_identities')
          .select(['id', 'label'])
          .where('user_id', '=', userId)
          .execute();
        const identity = identities.find((item) => item.id === request.params.id);
        if (!identity) throw notFound('Linked account');
        const user = await trx
          .selectFrom('users')
          .select('password_hash')
          .where('id', '=', userId)
          .executeTakeFirstOrThrow();
        if (user.password_hash === null && identities.length === 1) {
          throw conflict('last_sign_in_method', 'This is your only way to sign in');
        }
        await trx.deleteFrom('user_identities').where('id', '=', identity.id).execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'account.identity-unlinked',
          details: { label: identity.label },
        });
      });
      return reply.code(204).send(null);
    },
  );
}
