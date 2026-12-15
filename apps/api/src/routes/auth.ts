import { hashPassword, hashToken, randomToken, verifyPassword } from '@lavalink-manager/crypto';
import type { Row } from '@lavalink-manager/db';
import {
  loginResultSchema,
  loginSchema,
  type Me,
  meSchema,
  permissions,
  reauthenticateSchema,
  twoFactorLoginSchema,
} from '@lavalink-manager/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { ApiError, tooManyRequests } from '../errors.js';
import { actorOf, clearCookie, cookiesFor, principalOf, setCookie } from '../plugins/auth.js';
import { Throttle } from '../security/throttle.js';
import { can } from '../services/access.js';
import { noContent, perMinute } from './common.js';
import { useSecondFactor } from './two-factor.js';

/** The server ends sessions earlier. This only stops browsers from keeping dead cookies. */
export const SESSION_COOKIE_SECONDS = 14 * 86_400;

const CHALLENGE_MS = 5 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60_000;

const invalidCredentials = () =>
  new ApiError(401, 'invalid_credentials', 'The username or password is not correct');
const invalidCode = () => new ApiError(401, 'invalid_code', 'The code is not correct');

// Checked for unknown users, so that the response time does not reveal which names exist.
const decoyHash = hashPassword(randomToken());

async function startSession(
  context: Context,
  request: FastifyRequest,
  reply: FastifyReply,
  user: Row<'users'>,
  method: string,
): Promise<void> {
  const agent = request.headers['user-agent'] ?? '';
  const token = await context.sessions.create(user.id, request.ip, agent);
  const jar = cookiesFor(context.config.publicUrl);
  setCookie(reply, jar, 'session', token, SESSION_COOKIE_SECONDS);
  await context.audit.record(context.db, {
    actor: { type: 'user', id: user.id, name: user.username, ip: request.ip },
    action: 'auth.signed-in',
    details: { method },
  });
}

/** Gives the browser a session, or returns a challenge if the user has two-factor turned on. */
export async function signIn(
  context: Context,
  request: FastifyRequest,
  reply: FastifyReply,
  user: Row<'users'>,
  method: string,
): Promise<string | null> {
  if (user.totp_enabled !== 1) {
    await startSession(context, request, reply, user, method);
    return null;
  }
  const challenge = randomToken();
  await context.db
    .insertInto('auth_flows')
    .values({
      id: hashToken(challenge),
      kind: 'two-factor',
      user_id: user.id,
      provider_id: null,
      data: JSON.stringify({ method }),
      attempts: 0,
      expires_at: Date.now() + CHALLENGE_MS,
    })
    .execute();
  return challenge;
}

export function authRoutes(app: App, context: Context, signInLimit: number): void {
  const { db, audit, sessions, config } = context;
  const jar = cookiesFor(config.publicUrl);
  // The wide limit stops guessing from many addresses. It is high, because reaching it also
  // locks out the real user for a while.
  const perAddress = new Throttle(5, WINDOW_MS);
  const perUser = new Throttle(50, WINDOW_MS);

  const assertNotBlocked = (username: string, ip: string) => {
    if (perAddress.isBlocked(`${ip} ${username}`) || perUser.isBlocked(username)) {
      throw tooManyRequests();
    }
  };
  const recordFailure = async (
    request: FastifyRequest,
    username: string,
    user: Row<'users'> | undefined,
    reason: string,
  ) => {
    perAddress.fail(`${request.ip} ${username}`);
    perUser.fail(username);
    await audit.record(db, {
      actor: { type: 'anonymous', id: null, name: 'Not signed in', ip: request.ip },
      action: 'auth.sign-in-failed',
      result: 'failure',
      // People sometimes type a password as the username, so unknown names are not stored.
      ...(user ? { target: { type: 'user', id: user.id, name: user.username } } : {}),
      details: { reason },
    });
  };
  const findUser = (username: string) =>
    db.selectFrom('users').selectAll().where('username', '=', username).executeTakeFirst();
  const checkPassword = async (user: Row<'users'> | undefined, password: string) => {
    const matches = await verifyPassword(password, user?.password_hash ?? (await decoyHash));
    return matches && user?.password_hash != null && user.disabled === 0;
  };

  app.post(
    '/auth/login',
    {
      config: { auth: 'none', ...perMinute(signInLimit) },
      schema: { tags: ['Sign-in'], body: loginSchema, response: { 200: loginResultSchema } },
    },
    async (request, reply) => {
      const { username, password } = request.body;
      assertNotBlocked(username, request.ip);
      const user = await findUser(username);
      if (!(await checkPassword(user, password)) || !user) {
        await recordFailure(request, username, user, 'wrong username or password');
        throw invalidCredentials();
      }
      const challenge = await signIn(context, request, reply, user, 'password');
      if (challenge !== null) return { status: 'two-factor-required' as const, challenge };
      perAddress.clear(`${request.ip} ${username}`);
      return { status: 'signed-in' as const };
    },
  );

  app.post(
    '/auth/login/two-factor',
    {
      config: { auth: 'none', ...perMinute(signInLimit) },
      schema: { tags: ['Sign-in'], body: twoFactorLoginSchema, response: { 204: noContent } },
    },
    async (request, reply) => {
      const id = hashToken(request.body.challenge);
      // Counting before checking means that parallel guesses cannot exceed the limit.
      const flow = await db
        .updateTable('auth_flows')
        .set((eb) => ({ attempts: eb('attempts', '+', 1) }))
        .where('id', '=', id)
        .where('kind', '=', 'two-factor')
        .where('attempts', '<', MAX_CODE_ATTEMPTS)
        .where('expires_at', '>', Date.now())
        .returningAll()
        .executeTakeFirst();
      const user = await db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', flow?.user_id ?? '')
        .where('disabled', '=', 0)
        .executeTakeFirst();
      if (!flow || !user) {
        throw new ApiError(401, 'challenge_expired', 'This sign-in has expired. Start again.');
      }
      assertNotBlocked(user.username, request.ip);
      const factor = await useSecondFactor(context, user, request.body.code);
      if (!factor) {
        await recordFailure(request, user.username, user, 'wrong two-factor code');
        throw invalidCode();
      }
      await db.deleteFrom('auth_flows').where('id', '=', id).execute();
      perAddress.clear(`${request.ip} ${user.username}`);
      const { method } = JSON.parse(flow.data) as { method: string };
      await startSession(context, request, reply, user, `${method} and ${factor}`);
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/auth/reauthenticate',
    {
      config: { auth: 'session', ...perMinute(signInLimit) },
      schema: { tags: ['Sign-in'], body: reauthenticateSchema, response: { 204: noContent } },
    },
    async (request, reply) => {
      const principal = principalOf(request);
      assertNotBlocked(principal.name, request.ip);
      const user = await findUser(principal.name);
      if (!(await checkPassword(user, request.body.password)) || !user) {
        await recordFailure(request, principal.name, user, 'wrong password when confirming');
        throw new ApiError(403, 'invalid_credentials', 'The password is not correct');
      }
      if (user.totp_enabled === 1) {
        if (request.body.code === undefined) {
          throw new ApiError(403, 'code_required', 'Enter your two-factor code as well');
        }
        if (!(await useSecondFactor(context, user, request.body.code))) {
          await recordFailure(request, principal.name, user, 'wrong code when confirming');
          throw new ApiError(403, 'invalid_code', 'The code is not correct');
        }
      }
      perAddress.clear(`${request.ip} ${principal.name}`);
      await sessions.markFresh(principal.credentialId);
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/auth/logout',
    {
      config: { auth: 'session' },
      schema: { tags: ['Sign-in'], response: { 204: noContent } },
    },
    async (request, reply) => {
      const principal = principalOf(request);
      await sessions.revoke(principal.userId, principal.credentialId);
      await audit.record(db, { actor: actorOf(request), action: 'auth.signed-out' });
      clearCookie(reply, jar, 'session');
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/auth/me',
    { schema: { tags: ['Sign-in'], response: { 200: meSchema } } },
    async (request): Promise<Me> => {
      const principal = principalOf(request);
      const user = await db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', principal.userId)
        .executeTakeFirstOrThrow();
      const codes = await db
        .selectFrom('recovery_codes')
        .select('id')
        .where('user_id', '=', user.id)
        .execute();
      return {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        hasPassword: user.password_hash !== null,
        twoFactorEnabled: user.totp_enabled === 1,
        recoveryCodesLeft: codes.length,
        permissions: permissions.filter((permission) => can(principal, permission)),
        hostPermissions: Object.fromEntries(
          [
            ...new Set(principal.grants.filter((g) => g.scope === 'host').map((g) => g.scopeId)),
          ].map((hostId) => [hostId, permissions.filter((p) => can(principal, p, { hostId }))]),
        ),
        // Only what was given for the instance itself. Rights on its host are listed above.
        instancePermissions: Object.fromEntries(
          [
            ...new Set(
              principal.grants.filter((g) => g.scope === 'instance').map((g) => g.scopeId),
            ),
          ].map((instanceId) => [
            instanceId,
            permissions.filter((p) => can(principal, p, { instanceId })),
          ]),
        ),
      };
    },
  );
}
