/** Every action a user or API key can be allowed to perform. Some belong to later phases. */
export const permissionDescriptions = {
  'system.read': 'View system information',
  'system.manage': 'Change system settings and sign-in providers',
  'encryption.manage': 'Re-encrypt secrets after a master key change',
  'users.read': 'View users',
  'users.manage': 'Create, change and delete users',
  'owners.manage': 'Create, change and delete owners',
  'roles.manage': 'Create, change and delete roles',
  'api-keys.manage': 'Create and revoke own API keys',
  'audit.read': 'View and export the audit log',
  'secrets.read': 'View which secrets exist, never their values',
  'secrets.manage': 'Add, replace and revoke secrets',
  'jobs.read': 'View background jobs',
  'jobs.manage': 'Start, retry and cancel background jobs',
  'hosts.read': 'View Docker hosts',
  'hosts.manage': 'Register, change and remove Docker hosts',
  'instances.read': 'View Lavalink instances',
  'instances.operate': 'Start, stop and restart instances',
  'instances.manage': 'Create, configure and delete instances',
  'distributions.manage': 'Add forks, custom images, server JAR files and voice platforms',
  'network.manage': 'Change addresses, ports and networks',
  'plugins.read': 'View plugins',
  'plugins.manage': 'Install, update and remove plugins',
  'plugins.upload': 'Upload custom plugin JAR files',
  'sources.read': 'View music sources',
  'sources.manage': 'Configure music sources and linked accounts',
  'updates.read': 'View updates',
  'updates.manage': 'Apply updates and change update policies',
  'monitoring.read': 'View metrics, health and logs',
  'backups.read': 'View backups',
  'backups.manage': 'Create, restore and delete backups',
  'notifications.manage': 'Configure notifications',
} as const;

export type Permission = keyof typeof permissionDescriptions;

export const permissions = Object.keys(permissionDescriptions) as [Permission, ...Permission[]];

/** Always need a recent sign-in by a person, so an API key can never use them. */
export const sessionOnlyPermissions: readonly Permission[] = [
  'encryption.manage',
  'users.manage',
  'owners.manage',
  'roles.manage',
  'api-keys.manage',
  'secrets.manage',
];

export const OWNER_ROLE_ID = 'owner';

export interface BuiltInRole {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly Permission[];
}

const readOnly: Permission[] = [
  'system.read',
  'hosts.read',
  'instances.read',
  'plugins.read',
  'sources.read',
  'updates.read',
];

export const builtInRoles: readonly BuiltInRole[] = [
  {
    id: OWNER_ROLE_ID,
    name: 'Owner',
    description: 'Everything, including owners and encryption keys',
    permissions,
  },
  {
    id: 'administrator',
    name: 'Administrator',
    description: 'Everything except owners and encryption keys',
    permissions: permissions.filter((p) => p !== 'owners.manage' && p !== 'encryption.manage'),
  },
  {
    id: 'server-manager',
    name: 'Server Manager',
    description: 'Instances, networking, configuration, updates and backups',
    permissions: [
      ...readOnly,
      'api-keys.manage',
      'jobs.read',
      'jobs.manage',
      'instances.operate',
      'instances.manage',
      'network.manage',
      'updates.manage',
      'monitoring.read',
      'backups.read',
      'backups.manage',
    ],
  },
  {
    id: 'plugin-manager',
    name: 'Plugin Manager',
    description: 'Plugins and music sources',
    permissions: [...readOnly, 'api-keys.manage', 'plugins.manage', 'sources.manage'],
  },
  {
    id: 'monitoring',
    name: 'Monitoring',
    description: 'Status, metrics and logs',
    permissions: [...readOnly, 'api-keys.manage', 'jobs.read', 'monitoring.read', 'backups.read'],
  },
  {
    id: 'read-only',
    name: 'Read-only',
    description: 'Status and settings without secrets',
    permissions: readOnly,
  },
];

/** A permission held everywhere, or only for one host or instance. */
export interface Grant {
  readonly permission: Permission;
  readonly scope: 'global' | 'host' | 'instance';
  /** Empty for global grants. */
  readonly scopeId: string;
}

export interface ResourceRef {
  readonly hostId?: string;
  readonly instanceId?: string;
}

/** True if it is held for at least one host or instance. Check each item again when listing. */
export const isAllowedAnywhere = (grants: readonly Grant[], permission: Permission): boolean =>
  grants.some((grant) => grant.permission === permission);

/**
 * Without a resource, only a global grant is enough. An instance should be passed with its host,
 * so that a grant on the host covers every instance on it.
 */
export function isAllowed(
  grants: readonly Grant[],
  permission: Permission,
  resource: ResourceRef = {},
): boolean {
  return grants.some((grant) => {
    if (grant.permission !== permission) return false;
    switch (grant.scope) {
      case 'global':
        return true;
      case 'host':
        return resource.hostId !== undefined && grant.scopeId === resource.hostId;
      case 'instance':
        return resource.instanceId !== undefined && grant.scopeId === resource.instanceId;
    }
  });
}
