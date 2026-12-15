import { type Db, flag, newId, type Row } from '@lavalink-manager/db';
import {
  createProviderSchema,
  OWNER_ROLE_ID,
  providerSchema,
  publicProviderSchema,
  updateProviderSchema,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { ApiError, badRequest, isUniqueViolation, notFound } from '../errors.js';
import {
  actorOf,
  assertFresh,
  clearCookie,
  cookiesFor,
  principalOf,
  setCookie,
} from '../plugins/auth.js';
import type { Principal } from '../services/access.js';
import {
  assertIssuerAllowed,
  CALLBACK_PATH,
  type ProviderIdentity,
} from '../services/providers.js';
import { signIn } from './auth.js';
import { idParams, noContent, perMinute } from './common.js';

/** Makes a valid username that is not taken, based on the name at the provider. */
async function freeUsername(db: Db, label: string): Promise<string> {
  const base = label
    .toLowerCase()
    .replace(/@.*/, '')
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^[._-]+/, '')
    .slice(0, 24)
    .padEnd(3, '0');
  for (let suffix = 1; ; suffix += 1) {
    const username = suffix === 1 ? base : `${base}-${suffix}`;
    const taken = await db
      .selectFrom('users')
      .select('id')
      .where('username', '=', username)
      .executeTakeFirst();
    if (!taken) return username;
  }
}

async function createUserFor(
  { db, audit }: Context,
  { provider, subject, label }: ProviderIdentity,
  ip: string,
): Promise<Row<'users'>> {
  return db.transaction().execute(async (trx) => {
    const now = Date.now();
    const user: Row<'users'> = {
      id: newId(),
      username: await freeUsername(trx, label),
      display_name: label.slice(0, 64),
      password_hash: null,
      disabled: 0,
      totp_secret_id: null,
      totp_enabled: 0,
      totp_last_step: 0,
      created_at: now,
      last_login_at: null,
    };
    await trx.insertInto('users').values(user).execute();
    await trx
      .insertInto('user_identities')
      .values({
        id: newId(),
        user_id: user.id,
        provider_id: provider.id,
        subject,
        label,
        created_at: now,
      })
      .execute();
    await trx
      .insertInto('role_assignments')
      .values({
        id: newId(),
        user_id: user.id,
        role_id: provider.default_role_id,
        scope: 'global',
        scope_id: '',
      })
      .execute();
    await audit.record(trx, {
      actor: { type: 'anonymous', id: null, name: 'Not signed in', ip },
      action: 'user.created',
      target: { type: 'user', id: user.id, name: user.username },
      details: { provider: provider.name, roleIds: [provider.default_role_id] },
    });
    return user;
  });
}

function signInRoutes(app: App, context: Context, signInLimit: number): void {
  const { db, audit, providers, config } = context;
  const jar = cookiesFor(config.publicUrl);

  app.get(
    '/auth/providers',
    {
      config: { auth: 'none' },
      schema: { tags: ['Sign-in'], response: { 200: z.array(publicProviderSchema) } },
    },
    () =>
      db
        .selectFrom('auth_providers')
        .select(['id', 'kind', 'name'])
        .where('enabled', '=', 1)
        .orderBy('name')
        .execute(),
  );

  app.post(
    '/auth/providers/:id/start',
    {
      config: { auth: 'none', ...perMinute(signInLimit) },
      schema: {
        tags: ['Sign-in'],
        params: idParams,
        body: z.object({ mode: z.enum(['login', 'link']) }),
        response: { 200: z.object({ url: z.string() }) },
      },
    },
    async (request, reply) => {
      const { mode } = request.body;
      let userId: string | null = null;
      if (mode === 'link') {
        const principal = principalOf(request);
        // A linked identity is a way to sign in, so a stolen session must not be enough.
        assertFresh(principal);
        userId = principal.userId;
      }
      const flow = await providers
        .begin(request.params.id, mode, userId)
        .catch((error: unknown) => {
          if (error instanceof ApiError) throw error;
          context.logger.warn({ err: error }, 'Sign-in provider is not reachable');
          throw new ApiError(
            502,
            'provider_unavailable',
            'The sign-in provider did not answer correctly. Check its settings.',
          );
        });
      setCookie(reply, jar, 'flow', flow.state, flow.maxAgeSeconds);
      return { url: flow.url };
    },
  );

  const link = async (
    identity: ProviderIdentity,
    existingUserId: string | undefined,
    principal: Principal | null,
    ip: string,
  ): Promise<string> => {
    if (principal?.type !== 'user' || principal.userId !== identity.userId) {
      return '/login?error=invalid_flow';
    }
    if (existingUserId !== undefined) {
      return existingUserId === principal.userId
        ? '/account?linked=1'
        : '/account?error=already_linked';
    }
    const { provider, subject, label } = identity;
    try {
      await db.transaction().execute(async (trx) => {
        await trx
          .insertInto('user_identities')
          .values({
            id: newId(),
            user_id: principal.userId,
            provider_id: provider.id,
            subject,
            label,
            created_at: Date.now(),
          })
          .execute();
        await audit.record(trx, {
          actor: { type: 'user', id: principal.userId, name: principal.name, ip },
          action: 'account.identity-linked',
          details: { provider: provider.name, label },
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) return '/account?error=already_linked';
      throw error;
    }
    return '/account?linked=1';
  };

  app.get(
    CALLBACK_PATH.replace('/api/v1', ''),
    {
      config: { auth: 'none', ...perMinute(signInLimit) },
      schema: { tags: ['Sign-in'], summary: 'The provider sends the browser back here' },
    },
    async (request, reply) => {
      clearCookie(reply, jar, 'flow');
      const go = (path: string) => reply.redirect(`${config.publicUrl}${path}`);

      let identity: ProviderIdentity;
      try {
        const query = request.url.split('?')[1] ?? '';
        identity = await providers.finish(query, request.cookies[jar.flow]);
      } catch (error) {
        context.logger.warn({ err: error }, 'Sign-in through a provider failed');
        const code = error instanceof ApiError ? error.code : 'provider_failed';
        return go(`${request.principal ? '/account' : '/login'}?error=${code}`);
      }

      const existing = await db
        .selectFrom('user_identities')
        .innerJoin('users', 'users.id', 'user_identities.user_id')
        .selectAll('users')
        .where('provider_id', '=', identity.provider.id)
        .where('subject', '=', identity.subject)
        .executeTakeFirst();
      if (identity.mode === 'link') {
        return go(await link(identity, existing?.id, request.principal, request.ip));
      }
      if (existing?.disabled === 1) return go('/login?error=account_disabled');
      // Matching by name or email would let a provider take over existing accounts.
      if (!existing && identity.provider.allow_signup !== 1) return go('/login?error=not_linked');
      const user = existing ?? (await createUserFor(context, identity, request.ip));
      const challenge = await signIn(context, request, reply, user, identity.provider.name);
      // After `#`, so that the challenge is not sent to a server or stored in its logs.
      return go(challenge === null ? '/' : `/login#challenge=${challenge}`);
    },
  );
}

export function providerRoutes(app: App, context: Context, signInLimit: number): void {
  signInRoutes(app, context, signInLimit);

  const { db, audit, access, providers, secrets } = context;
  const tags = ['Sign-in providers'];
  const guard = { permission: 'system.manage', fresh: true } as const;

  const assertDefaultRole = async (principal: Principal, roleId: string, trx: Db) => {
    if (roleId === OWNER_ROLE_ID) {
      throw badRequest('invalid_default_role', 'New users cannot become owners automatically');
    }
    await access.assertCanAssign(principal, [roleId], [], [], trx);
  };
  const find = async (trx: Db, id: string) => {
    const row = await trx
      .selectFrom('auth_providers')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound('Sign-in provider');
    return row;
  };

  app.get(
    '/sign-in-providers',
    {
      config: { permission: 'system.manage' },
      schema: { tags, response: { 200: z.array(providerSchema) } },
    },
    async () => {
      const rows = await db.selectFrom('auth_providers').selectAll().orderBy('name').execute();
      return rows.map((row) => providers.toProvider(row));
    },
  );

  app.post(
    '/sign-in-providers',
    {
      config: guard,
      schema: { tags, body: createProviderSchema, response: { 201: providerSchema } },
    },
    async (request, reply) => {
      const { body } = request;
      if (body.issuer !== null) assertIssuerAllowed(body.issuer);
      const row = await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        await assertDefaultRole(principalOf(request), body.defaultRoleId, trx);
        const secretName = `${body.name} client secret`;
        const created: Row<'auth_providers'> = {
          id: newId(),
          kind: body.kind,
          name: body.name,
          issuer: body.issuer,
          client_id: body.clientId,
          secret_id: await secrets.create(trx, secretName, 'sign-in-provider', body.clientSecret),
          enabled: flag(body.enabled),
          allow_signup: flag(body.allowSignup),
          default_role_id: body.defaultRoleId,
          created_at: Date.now(),
        };
        await trx.insertInto('auth_providers').values(created).execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'sign-in-provider.created',
          target: { type: 'sign-in-provider', id: created.id, name: created.name },
          details: { kind: body.kind, issuer: body.issuer, allowSignup: body.allowSignup },
        });
        return created;
      });
      return reply.code(201).send(providers.toProvider(row));
    },
  );

  app.patch(
    '/sign-in-providers/:id',
    {
      config: guard,
      schema: {
        tags,
        params: idParams,
        body: updateProviderSchema,
        response: { 200: providerSchema },
      },
    },
    async (request) => {
      const { body } = request;
      const row = await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        const current = await find(trx, request.params.id);
        const issuer = body.issuer === undefined ? current.issuer : body.issuer;
        if ((current.kind === 'oidc') !== (issuer !== null)) {
          throw badRequest('invalid_issuer', 'An issuer URL is required for OIDC only');
        }
        if (issuer !== null) assertIssuerAllowed(issuer);
        // Accounts are matched by the ID at the provider, which means nothing at another one.
        if (issuer !== current.issuer) {
          const linked = await trx
            .selectFrom('user_identities')
            .select('id')
            .where('provider_id', '=', current.id)
            .executeTakeFirst();
          if (linked) {
            throw badRequest(
              'issuer_in_use',
              'Accounts are linked to this issuer. Add a new provider instead.',
            );
          }
        }
        if (body.defaultRoleId !== undefined) {
          await assertDefaultRole(principalOf(request), body.defaultRoleId, trx);
        }
        if (body.clientSecret !== undefined) {
          await secrets.replace(trx, current.secret_id, body.clientSecret);
        }
        const next: Row<'auth_providers'> = {
          ...current,
          issuer,
          name: body.name ?? current.name,
          client_id: body.clientId ?? current.client_id,
          enabled: body.enabled === undefined ? current.enabled : flag(body.enabled),
          allow_signup:
            body.allowSignup === undefined ? current.allow_signup : flag(body.allowSignup),
          default_role_id: body.defaultRoleId ?? current.default_role_id,
        };
        await trx.updateTable('auth_providers').set(next).where('id', '=', next.id).execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'sign-in-provider.updated',
          target: { type: 'sign-in-provider', id: next.id, name: next.name },
          details: { changed: Object.keys(body) },
        });
        return next;
      });
      return providers.toProvider(row);
    },
  );

  app.delete(
    '/sign-in-providers/:id',
    { config: guard, schema: { tags, params: idParams, response: { 204: noContent } } },
    async (request, reply) => {
      await db.transaction().execute(async (trx) => {
        const row = await find(trx, request.params.id);
        await trx.deleteFrom('auth_providers').where('id', '=', row.id).execute();
        await trx.deleteFrom('secrets').where('id', '=', row.secret_id).execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'sign-in-provider.deleted',
          target: { type: 'sign-in-provider', id: row.id, name: row.name },
        });
      });
      return reply.code(204).send(null);
    },
  );
}
