import { newId } from '@lavalink-manager/db';
import { type Role, roleSchema, saveRoleSchema } from '@lavalink-manager/shared';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { badRequest, conflict, isUniqueViolation, notFound } from '../errors.js';
import { actorOf, principalOf } from '../plugins/auth.js';
import { idParams, noContent } from './common.js';

export function roleRoutes(app: App, context: Context): void {
  const { db, audit, access, events } = context;
  const tags = ['Roles'];
  const guard = { permission: 'roles.manage', fresh: true } as const;
  const tooMuch = 'A role cannot have permissions that you do not have';

  const editable = (roles: Role[], id: string): Role => {
    const role = roles.find((item) => item.id === id);
    if (!role) throw notFound('Role');
    if (role.builtIn) throw badRequest('built_in_role', 'Built-in roles cannot be changed');
    return role;
  };
  const assertNameFree = (roles: Role[], name: string, exceptId?: string) => {
    const same = (role: Role) =>
      role.id !== exceptId && role.name.toLowerCase() === name.toLowerCase();
    if (roles.some(same)) throw conflict('role_name_taken', 'This role name is already in use');
  };

  app.get(
    '/roles',
    {
      config: { permission: 'users.read' },
      schema: { tags, response: { 200: z.array(roleSchema) } },
    },
    () => access.roles(),
  );

  app.post(
    '/roles',
    {
      config: { ...guard, idempotent: true },
      schema: { tags, body: saveRoleSchema, response: { 201: roleSchema } },
    },
    async (request, reply) => {
      const { name, description, permissions } = request.body;
      access.assertCovers(principalOf(request), permissions, tooMuch);
      const role: Role = {
        id: newId(),
        name,
        description,
        permissions: [...new Set(permissions)],
        builtIn: false,
        userCount: 0,
      };
      await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        assertNameFree(await access.roles(trx), name);
        await trx
          .insertInto('roles')
          .values({
            id: role.id,
            name,
            description,
            permissions: JSON.stringify(role.permissions),
            created_at: Date.now(),
          })
          .execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'role.created',
          target: { type: 'role', id: role.id, name },
          details: { permissions: role.permissions },
        });
      });
      return reply.code(201).send(role);
    },
  );

  app.put(
    '/roles/:id',
    {
      config: guard,
      schema: { tags, params: idParams, body: saveRoleSchema, response: { 200: roleSchema } },
    },
    async (request) => {
      const { name, description } = request.body;
      const permissions = [...new Set(request.body.permissions)];
      const role = await db
        .transaction()
        .execute(async (trx) => {
          await access.lockRoles(trx);
          const roles = await access.roles(trx);
          const before = editable(roles, request.params.id);
          assertNameFree(roles, name, before.id);
          const changed = [...before.permissions, ...permissions];
          access.assertCovers(principalOf(request), changed, tooMuch);
          await trx
            .updateTable('roles')
            .set({ name, description, permissions: JSON.stringify(permissions) })
            .where('id', '=', before.id)
            .execute();
          await audit.record(trx, {
            actor: actorOf(request),
            action: 'role.updated',
            target: { type: 'role', id: before.id, name },
            details: {
              added: permissions.filter((p) => !before.permissions.includes(p)),
              removed: before.permissions.filter((p) => !permissions.includes(p)),
            },
          });
          return { ...before, name, description, permissions };
        })
        .catch((error: unknown) => {
          if (isUniqueViolation(error)) {
            throw conflict('role_name_taken', 'This role name is already in use');
          }
          throw error;
        });
      events.emit('accessChanged');
      return role;
    },
  );

  app.delete(
    '/roles/:id',
    { config: guard, schema: { tags, params: idParams, response: { 204: noContent } } },
    async (request, reply) => {
      await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        const role = editable(await access.roles(trx), request.params.id);
        access.assertCovers(principalOf(request), role.permissions, tooMuch);
        const provider = await trx
          .selectFrom('auth_providers')
          .select('name')
          .where('default_role_id', '=', role.id)
          .executeTakeFirst();
        if (role.userCount > 0 || provider) {
          throw conflict(
            'role_in_use',
            provider
              ? `New users from ${provider.name} get this role`
              : 'Users still have this role',
          );
        }
        await trx.deleteFrom('roles').where('id', '=', role.id).execute();
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'role.deleted',
          target: { type: 'role', id: role.id, name: role.name },
        });
      });
      return reply.code(204).send(null);
    },
  );
}
