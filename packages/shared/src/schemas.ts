import { z } from 'zod';

import { permissions } from './permissions.js';

/** Milliseconds since 1970, UTC. */
const time = z.number().int();
const nullableTime = time.nullable();

export const permissionSchema = z.enum(permissions);

export const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string(),
  }),
});

export const pageQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

// Accounts ---------------------------------------------------------------------------------------

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, {
    error: 'Use 3 to 32 letters, numbers, dots, dashes or underscores',
  });
export const newPasswordSchema = z
  .string()
  .min(12, { error: 'Use at least 12 characters' })
  .max(256);
const displayNameSchema = z.string().trim().min(1).max(64);
const twoFactorCodeSchema = z.string().trim().min(6).max(32);

export const setupStatusSchema = z.object({ required: z.boolean() });
export const setupSchema = z.object({
  code: z.string().trim().min(1).max(64),
  username: usernameSchema,
  displayName: displayNameSchema,
  password: newPasswordSchema,
});

export const loginSchema = z.object({
  username: z.string().trim().toLowerCase().min(1).max(64),
  password: z.string().min(1).max(256),
});
export const loginResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('signed-in') }),
  z.object({ status: z.literal('two-factor-required'), challenge: z.string() }),
]);
export const twoFactorLoginSchema = z.object({
  challenge: z.string().min(1).max(128),
  code: twoFactorCodeSchema,
});
export const reauthenticateSchema = z.object({
  password: z.string().min(1).max(256),
  code: twoFactorCodeSchema.optional(),
});

export const meSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  hasPassword: z.boolean(),
  twoFactorEnabled: z.boolean(),
  recoveryCodesLeft: z.number().int(),
  permissions: z.array(permissionSchema),
  /** Extra permissions that count for one host only, by host ID. */
  hostPermissions: z.record(z.string(), z.array(permissionSchema)),
  /** The same for single instances, by instance ID. */
  instancePermissions: z.record(z.string(), z.array(permissionSchema)),
});
export type Me = z.infer<typeof meSchema>;

export const updateProfileSchema = z.object({ displayName: displayNameSchema });
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: newPasswordSchema,
});
export const twoFactorSetupSchema = z.object({ secret: z.string(), uri: z.string() });
export const twoFactorEnableSchema = z.object({ code: twoFactorCodeSchema });
export const recoveryCodesSchema = z.object({ recoveryCodes: z.array(z.string()) });

export const sessionSchema = z.object({
  id: z.string(),
  current: z.boolean(),
  userAgent: z.string(),
  ip: z.string(),
  createdAt: time,
  lastUsedAt: time,
  expiresAt: time,
});
export type SessionInfo = z.infer<typeof sessionSchema>;

export const identitySchema = z.object({
  id: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  label: z.string(),
  createdAt: time,
});
export type Identity = z.infer<typeof identitySchema>;

/** A role that counts for one host, and everything on it. */
const hostRoleSchema = z.object({
  roleId: z.string().min(1).max(64),
  hostId: z.string().min(1).max(64),
});
export type HostRole = z.infer<typeof hostRoleSchema>;
const instanceRoleSchema = z.object({
  roleId: z.string().min(1).max(64),
  instanceId: z.string().min(1).max(64),
});
export type InstanceRole = z.infer<typeof instanceRoleSchema>;

export const userSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  disabled: z.boolean(),
  twoFactorEnabled: z.boolean(),
  hasPassword: z.boolean(),
  /** Roles that count everywhere. */
  roleIds: z.array(z.string()),
  hostRoles: z.array(hostRoleSchema),
  instanceRoles: z.array(instanceRoleSchema),
  createdAt: time,
  lastLoginAt: nullableTime,
});
export type User = z.infer<typeof userSchema>;

const roleIdsSchema = z.array(z.string().min(1).max(64)).max(20);
const hostRolesSchema = z.array(hostRoleSchema).max(200);
const instanceRolesSchema = z.array(instanceRoleSchema).max(200);
const needsRole = { path: ['roleIds'], error: 'Choose at least one role' };
export const createUserSchema = z
  .object({
    username: usernameSchema,
    displayName: displayNameSchema,
    password: newPasswordSchema,
    roleIds: roleIdsSchema,
    hostRoles: hostRolesSchema.default([]),
    instanceRoles: instanceRolesSchema.default([]),
  })
  .refine(
    (user) => user.roleIds.length + user.hostRoles.length + user.instanceRoles.length > 0,
    needsRole,
  );
/** Roles that are left out stay as they are. */
export const updateUserSchema = z
  .object({
    displayName: displayNameSchema,
    disabled: z.boolean(),
    roleIds: roleIdsSchema,
    hostRoles: hostRolesSchema,
    instanceRoles: instanceRolesSchema,
  })
  .partial();
export const resetPasswordSchema = z.object({ password: newPasswordSchema });

// Roles and API keys -----------------------------------------------------------------------------

export const roleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  builtIn: z.boolean(),
  permissions: z.array(permissionSchema),
  userCount: z.number().int(),
});
export type Role = z.infer<typeof roleSchema>;

export const saveRoleSchema = z.object({
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(200).default(''),
  permissions: z.array(permissionSchema).min(1),
});

export const apiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  hint: z.string(),
  userId: z.string(),
  username: z.string(),
  permissions: z.array(permissionSchema),
  createdAt: time,
  expiresAt: nullableTime,
  lastUsedAt: nullableTime,
});
export type ApiKey = z.infer<typeof apiKeySchema>;

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(64),
  permissions: z.array(permissionSchema).min(1),
  expiresInDays: z.number().int().min(1).max(3650).nullable(),
});
export const createdApiKeySchema = z.object({ key: apiKeySchema, token: z.string() });

// Audit ------------------------------------------------------------------------------------------

export const auditEntrySchema = z.object({
  id: z.string(),
  at: time,
  actorType: z.enum(['user', 'api-key', 'system', 'anonymous']),
  actorId: z.string().nullable(),
  actorName: z.string(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  targetName: z.string().nullable(),
  result: z.enum(['success', 'failure']),
  ip: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;

export const auditFilterSchema = z.object({
  search: z.string().trim().max(100).optional(),
  action: z.string().trim().max(64).optional(),
  result: z.enum(['success', 'failure']).optional(),
  from: z.coerce.number().int().optional(),
  to: z.coerce.number().int().optional(),
});
export const auditExportSchema = auditFilterSchema.extend({ format: z.enum(['csv', 'json']) });

// Secrets ----------------------------------------------------------------------------------------

export const secretSchema = z.object({
  id: z.string(),
  name: z.string(),
  purpose: z.string(),
  hint: z.string(),
  createdAt: time,
  updatedAt: time,
  revokedAt: nullableTime,
  usedBy: z.array(z.string()),
});
export type SecretInfo = z.infer<typeof secretSchema>;

const secretValueSchema = z.string().min(1).max(16_384);
export const createSecretSchema = z.object({
  name: z.string().trim().min(1).max(100),
  value: secretValueSchema,
});
export const replaceSecretSchema = z.object({ value: secretValueSchema });

// Jobs -------------------------------------------------------------------------------------------

export const jobStates = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export const jobSchema = z.object({
  id: z.string(),
  type: z.string(),
  state: z.enum(jobStates),
  resource: z.string().nullable(),
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  progress: z.number().int().min(0).max(100),
  message: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: time,
  runAt: time,
  startedAt: nullableTime,
  finishedAt: nullableTime,
});
export type Job = z.infer<typeof jobSchema>;

export const jobFilterSchema = pageQuerySchema.extend({ state: z.enum(jobStates).optional() });
/** Jobs an administrator may start by hand. */
export const manualJobTypes = ['system.prune', 'versions.refresh'] as const;
export const startJobSchema = z.object({ type: z.enum(manualJobTypes) });

// Settings and system ----------------------------------------------------------------------------

const days = z.number().int().min(1).max(3650);
export const retentionSchema = z.object({ auditDays: days, jobDays: days });
export type Retention = z.infer<typeof retentionSchema>;
export const defaultRetention: Retention = { auditDays: 365, jobDays: 30 };

export const systemInfoSchema = z.object({
  version: z.string(),
  node: z.string(),
  platform: z.string(),
  database: z.enum(['sqlite', 'postgres']),
  startedAt: time,
  memoryBytes: z.number().int(),
  encryption: z.object({
    currentKeyId: z.string(),
    secretsOnOldKeys: z.number().int(),
  }),
});
export type SystemInfo = z.infer<typeof systemInfoSchema>;

export const providerKinds = ['oidc', 'discord'] as const;
export const publicProviderSchema = z.object({
  id: z.string(),
  kind: z.enum(providerKinds),
  name: z.string(),
});
export type PublicProvider = z.infer<typeof publicProviderSchema>;
export const providerSchema = publicProviderSchema.extend({
  issuer: z.string().nullable(),
  clientId: z.string(),
  enabled: z.boolean(),
  allowSignup: z.boolean(),
  defaultRoleId: z.string(),
  callbackUrl: z.string(),
});
export type Provider = z.infer<typeof providerSchema>;

const providerFields = {
  name: z.string().trim().min(1).max(40),
  issuer: z.url({ protocol: /^https?$/ }).nullable(),
  clientId: z.string().trim().min(1).max(200),
  enabled: z.boolean(),
  allowSignup: z.boolean(),
  defaultRoleId: z.string().min(1).max(64),
};
export const createProviderSchema = z
  .object({ kind: z.enum(providerKinds), clientSecret: secretValueSchema, ...providerFields })
  .refine((p) => (p.kind === 'oidc') === (p.issuer !== null), {
    error: 'An issuer URL is required for OIDC, and not used for Discord',
    path: ['issuer'],
  });
export const updateProviderSchema = z
  .object({ clientSecret: secretValueSchema, ...providerFields })
  .partial();
