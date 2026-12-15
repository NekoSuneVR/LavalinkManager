import { hashPassword } from '@lavalink-manager/crypto';
import { type Db, flag, newId } from '@lavalink-manager/db';
import {
  createUserSchema,
  type HostRole,
  type InstanceRole,
  resetPasswordSchema,
  updateUserSchema,
  type User,
  userSchema,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { badRequest, conflict, isUniqueViolation, notFound } from '../errors.js';
import { actorOf, principalOf } from '../plugins/auth.js';
import { removeTwoFactor } from './account.js';
import { idParams, noContent } from './common.js';

type Scope = 'global' | 'host' | 'instance';

async function listUsers(db: Db, id?: string): Promise<User[]> {
  let query = db.selectFrom('users').selectAll();
  if (id !== undefined) query = query.where('id', '=', id);
  const users = await query.orderBy('username').execute();
  const assignments = await db
    .selectFrom('role_assignments')
    .select(['user_id', 'role_id', 'scope', 'scope_id'])
    .execute();
  const of = (userId: string, scope: Scope) =>
    assignments.filter((item) => item.user_id === userId && item.scope === scope);
  return users.map((user) => ({
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    disabled: user.disabled === 1,
    twoFactorEnabled: user.totp_enabled === 1,
    hasPassword: user.password_hash !== null,
    roleIds: of(user.id, 'global').map((item) => item.role_id),
    hostRoles: of(user.id, 'host').map((item) => ({
      roleId: item.role_id,
      hostId: item.scope_id,
    })),
    instanceRoles: of(user.id, 'instance').map((item) => ({
      roleId: item.role_id,
      instanceId: item.scope_id,
    })),
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at,
  }));
}

async function getUser(db: Db, id: string): Promise<User> {
  const [user] = await listUsers(db, id);
  if (!user) throw notFound('User');
  return user;
}

/** Replaces all roles of one scope. */
async function setRoles(
  trx: Db,
  userId: string,
  scope: Scope,
  roles: readonly { readonly roleId: string; readonly scopeId: string }[],
): Promise<void> {
  await trx
    .deleteFrom('role_assignments')
    .where('user_id', '=', userId)
    .where('scope', '=', scope)
    .execute();
  const unique = new Map(roles.map((role) => [`${role.roleId} ${role.scopeId}`, role]));
  if (unique.size === 0) return;
  await trx
    .insertInto('role_assignments')
    .values(
      [...unique.values()].map(({ roleId, scopeId }) => ({
        id: newId(),
        user_id: userId,
        role_id: roleId,
        scope,
        scope_id: scopeId,
      })),
    )
    .execute();
}
const everywhere = (roleIds: readonly string[]) =>
  roleIds.map((roleId) => ({ roleId, scopeId: '' }));
const onHosts = (roles: readonly HostRole[]) =>
  roles.map(({ roleId, hostId }) => ({ roleId, scopeId: hostId }));
const onInstances = (roles: readonly InstanceRole[]) =>
  roles.map(({ roleId, instanceId }) => ({ roleId, scopeId: instanceId }));

export function userRoutes(app: App, context: Context): void {
  const { db, audit, access, sessions, events } = context;
  const tags = ['Users'];
  const guard = { permission: 'users.manage', fresh: true } as const;

  app.get(
    '/users',
    {
      config: { permission: 'users.read' },
      schema: { tags, response: { 200: z.array(userSchema) } },
    },
    () => listUsers(db),
  );

  app.post(
    '/users',
    {
      config: { ...guard, idempotent: true },
      schema: { tags, body: createUserSchema, response: { 201: userSchema } },
    },
    async (request, reply) => {
      const { username, displayName, password, roleIds, hostRoles, instanceRoles } = request.body;
      const passwordHash = await hashPassword(password);
      try {
        const user = await db.transaction().execute(async (trx) => {
          await access.lockRoles(trx);
          await access.assertCanAssign(
            principalOf(request),
            roleIds,
            hostRoles,
            instanceRoles,
            trx,
          );
          const id = newId();
          await trx
            .insertInto('users')
            .values({
              id,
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
          await setRoles(trx, id, 'global', everywhere(roleIds));
          await setRoles(trx, id, 'host', onHosts(hostRoles));
          await setRoles(trx, id, 'instance', onInstances(instanceRoles));
          await audit.record(trx, {
            actor: actorOf(request),
            action: 'user.created',
            target: { type: 'user', id, name: username },
            details: { roleIds, hostRoles, instanceRoles },
          });
          return getUser(trx, id);
        });
        return await reply.code(201).send(user);
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw conflict('username_taken', 'This username is already in use');
        }
        throw error;
      }
    },
  );

  app.patch(
    '/users/:id',
    {
      config: guard,
      schema: { tags, params: idParams, body: updateUserSchema, response: { 200: userSchema } },
    },
    async (request) => {
      const principal = principalOf(request);
      const { id } = request.params;
      const { displayName, disabled, roleIds, hostRoles, instanceRoles } = request.body;
      const changesRoles = [roleIds, hostRoles, instanceRoles].some((item) => item !== undefined);
      if (id === principal.userId && (disabled === true || changesRoles)) {
        throw badRequest('own_account', 'You cannot disable yourself or change your own roles');
      }
      const user = await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        const before = await getUser(trx, id);
        await access.assertCanManageUser(principal, id, trx);
        if (displayName !== undefined || disabled !== undefined) {
          await trx
            .updateTable('users')
            .set({
              ...(displayName === undefined ? {} : { display_name: displayName }),
              ...(disabled === undefined ? {} : { disabled: flag(disabled) }),
            })
            .where('id', '=', id)
            .execute();
        }
        if (disabled) await sessions.revokeAll(trx, id);
        if (changesRoles) {
          const global = roleIds ?? before.roleIds;
          const limited = hostRoles ?? before.hostRoles;
          const single = instanceRoles ?? before.instanceRoles;
          if (global.length + limited.length + single.length === 0) {
            throw badRequest('role_required', 'Choose at least one role');
          }
          await access.assertCanAssign(principal, global, limited, single, trx);
          await setRoles(trx, id, 'global', everywhere(global));
          await setRoles(trx, id, 'host', onHosts(limited));
          await setRoles(trx, id, 'instance', onInstances(single));
        }
        await access.assertOwnerRemains(trx);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'user.updated',
          target: { type: 'user', id, name: before.username },
          details: {
            ...(disabled === undefined ? {} : { disabled }),
            ...(roleIds === undefined ? {} : { rolesBefore: before.roleIds, rolesAfter: roleIds }),
            ...(hostRoles === undefined
              ? {}
              : { hostRolesBefore: before.hostRoles, hostRolesAfter: hostRoles }),
            ...(instanceRoles === undefined
              ? {}
              : { instanceRolesBefore: before.instanceRoles, instanceRolesAfter: instanceRoles }),
          },
        });
        return getUser(trx, id);
      });
      events.emit('accessChanged');
      return user;
    },
  );

  app.delete(
    '/users/:id',
    { config: guard, schema: { tags, params: idParams, response: { 204: noContent } } },
    async (request, reply) => {
      const principal = principalOf(request);
      const { id } = request.params;
      if (id === principal.userId) {
        throw badRequest('own_account', 'You cannot delete your own account');
      }
      await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        const user = await getUser(trx, id);
        await access.assertCanManageUser(principal, id, trx);
        await removeTwoFactor(trx, id);
        await trx.deleteFrom('users').where('id', '=', id).execute();
        await access.assertOwnerRemains(trx);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'user.deleted',
          target: { type: 'user', id, name: user.username },
        });
      });
      events.emit('accessChanged');
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/users/:id/password',
    {
      config: guard,
      schema: { tags, params: idParams, body: resetPasswordSchema, response: { 204: noContent } },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (id === principalOf(request).userId) {
        throw badRequest('own_account', 'Change your own password on the account page');
      }
      const passwordHash = await hashPassword(request.body.password);
      await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        const user = await getUser(trx, id);
        await access.assertCanManageUser(principalOf(request), id, trx);
        await trx
          .updateTable('users')
          .set({ password_hash: passwordHash })
          .where('id', '=', id)
          .execute();
        await sessions.revokeAll(trx, id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'user.password-reset',
          target: { type: 'user', id, name: user.username },
        });
      });
      events.emit('accessChanged');
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/users/:id/two-factor',
    { config: guard, schema: { tags, params: idParams, response: { 204: noContent } } },
    async (request, reply) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        const user = await getUser(trx, id);
        await access.assertCanManageUser(principalOf(request), id, trx);
        await removeTwoFactor(trx, id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'user.two-factor-removed',
          target: { type: 'user', id, name: user.username },
        });
      });
      return reply.code(204).send(null);
    },
  );
}
