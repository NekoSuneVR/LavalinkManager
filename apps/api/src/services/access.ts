import type { Db } from '@lavalink-manager/db';
import {
  builtInRoles,
  type Grant,
  type HostRole,
  type InstanceRole,
  isAllowed,
  isAllowedAnywhere,
  OWNER_ROLE_ID,
  type Permission,
  permissionSchema,
  type ResourceRef,
  type Role,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import { badRequest, conflict, forbidden } from '../errors.js';
import { serialise } from './settings.js';

/** Skips permissions that a later version removed, instead of failing. */
export const parsePermissions = (json: string): Permission[] =>
  z
    .array(z.string())
    .parse(JSON.parse(json))
    .filter((item): item is Permission => permissionSchema.safeParse(item).success);

export interface Principal {
  readonly type: 'user' | 'api-key';
  readonly userId: string;
  /** Name shown in the audit log. */
  readonly name: string;
  /** Session or API key ID. */
  readonly credentialId: string;
  readonly expiresAt: number | null;
  /** Zero for API keys, which can never perform actions that need a fresh sign-in. */
  readonly authenticatedAt: number;
  readonly grants: readonly Grant[];
}

export const can = (principal: Principal, permission: Permission, resource?: ResourceRef) =>
  isAllowed(principal.grants, permission, resource);

/** True if it is held for at least one host. Check each one again before showing it. */
export const canAnywhere = (principal: Principal, permission: Permission) =>
  isAllowedAnywhere(principal.grants, permission);

export class Access {
  constructor(private readonly db: Db) {}

  async roles(db: Db = this.db): Promise<Role[]> {
    const custom = await db.selectFrom('roles').selectAll().orderBy('name').execute();
    const counts = await db
      .selectFrom('role_assignments')
      .select((eb) => ['role_id', eb.fn.count('user_id').distinct().as('count')])
      .groupBy('role_id')
      .execute();
    const userCount = (id: string) => Number(counts.find((row) => row.role_id === id)?.count ?? 0);
    return [
      ...builtInRoles.map((role) => ({
        ...role,
        permissions: [...role.permissions],
        builtIn: true,
        userCount: userCount(role.id),
      })),
      ...custom.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        builtIn: false,
        permissions: parsePermissions(row.permissions),
        userCount: userCount(row.id),
      })),
    ];
  }

  async grantsOf(userId: string, db: Db = this.db): Promise<Grant[]> {
    const assignments = await db
      .selectFrom('role_assignments')
      .leftJoin('roles', 'roles.id', 'role_assignments.role_id')
      .select(['role_id', 'scope', 'scope_id', 'roles.permissions as custom'])
      .where('user_id', '=', userId)
      .execute();
    return assignments.flatMap(({ role_id, scope, scope_id, custom }) => {
      const granted =
        builtInRoles.find((role) => role.id === role_id)?.permissions ??
        (custom === null ? [] : parsePermissions(custom));
      return granted.map((permission) => ({ permission, scope, scopeId: scope_id }));
    });
  }

  /** Nobody can hand out, or take control of, more than they hold themselves. */
  assertCovers(
    principal: Principal,
    wanted: readonly Permission[],
    message: string,
    resource?: ResourceRef,
  ): void {
    if (!wanted.every((permission) => can(principal, permission, resource))) {
      throw forbidden(message);
    }
  }

  async assertCanManageUser(principal: Principal, userId: string, db: Db = this.db) {
    const grants = await this.grantsOf(userId, db);
    for (const { permission, scope, scopeId } of grants) {
      this.assertCovers(
        principal,
        [permission],
        'This user has permissions that you do not have',
        scope === 'global' ? {} : await this.#refOf(scope, scopeId, db),
      );
    }
  }

  /** An instance comes with its host, because roles on the host cover it. */
  async #refOf(scope: 'host' | 'instance', id: string, db: Db): Promise<ResourceRef> {
    if (scope === 'host') return { hostId: id };
    const row = await db
      .selectFrom('instances')
      .select('host_id')
      .where('id', '=', id)
      .executeTakeFirst();
    return { instanceId: id, ...(row ? { hostId: row.host_id } : {}) };
  }

  async assertCanAssign(
    principal: Principal,
    roleIds: readonly string[],
    hostRoles: readonly HostRole[],
    instanceRoles: readonly InstanceRole[],
    db: Db = this.db,
  ) {
    const instanceIds = [...new Set(instanceRoles.map(({ instanceId }) => instanceId))];
    for (const id of instanceIds) {
      const { hostId } = await this.#refOf('instance', id, db);
      if (hostId === undefined)
        throw badRequest('unknown_instance', 'This instance does not exist');
    }
    const roles = await this.roles(db);
    const wanted: { roleId: string; ref: ResourceRef }[] = [
      ...roleIds.map((roleId) => ({ roleId, ref: {} })),
      ...hostRoles.map(({ roleId, hostId }) => ({ roleId, ref: { hostId } })),
    ];
    for (const { roleId, instanceId } of instanceRoles) {
      wanted.push({ roleId, ref: await this.#refOf('instance', instanceId, db) });
    }
    for (const { roleId: id, ref } of wanted) {
      const role = roles.find((item) => item.id === id);
      if (!role) throw badRequest('unknown_role', `There is no role with ID ${id}`);
      this.assertCovers(
        principal,
        role.permissions,
        `The role ${role.name} has permissions that you do not have`,
        ref,
      );
    }
    const hostIds = [...new Set(hostRoles.map(({ hostId }) => hostId))];
    if (hostIds.length === 0) return;
    const found = await db.selectFrom('hosts').select('id').where('id', 'in', hostIds).execute();
    if (found.length < hostIds.length) throw badRequest('unknown_host', 'This host does not exist');
  }

  /** Call at the start of any transaction that changes who has which role. */
  async lockRoles(trx: Db): Promise<void> {
    await serialise(trx, 'roles');
  }

  /** Call at the end of a transaction that could remove an owner. */
  async assertOwnerRemains(trx: Db): Promise<void> {
    const owner = await trx
      .selectFrom('users')
      .innerJoin('role_assignments', 'role_assignments.user_id', 'users.id')
      .select('users.id')
      .where('role_id', '=', OWNER_ROLE_ID)
      .where('scope', '=', 'global')
      .where('disabled', '=', 0)
      .executeTakeFirst();
    if (!owner) throw conflict('last_owner', 'At least one active owner is required');
  }
}
