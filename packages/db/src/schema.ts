import type { Insertable, Kysely, Selectable } from 'kysely';

/** SQLite has no boolean type, so both databases store 0 or 1. */
export type Flag = 0 | 1;
export const flag = (value: boolean): Flag => (value ? 1 : 0);

export interface UsersTable {
  id: string;
  username: string;
  display_name: string;
  password_hash: string | null;
  disabled: Flag;
  /** Set during two-factor setup. Two-factor is active only when `totp_enabled` is 1. */
  totp_secret_id: string | null;
  totp_enabled: Flag;
  totp_last_step: number;
  created_at: number;
  last_login_at: number | null;
}

export interface RecoveryCodesTable {
  id: string;
  user_id: string;
  code_hash: string;
}

export interface SessionsTable {
  id: string;
  token_hash: string;
  user_id: string;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  /** Last time the password or provider was checked. Dangerous actions need a recent one. */
  authenticated_at: number;
  ip: string;
  user_agent: string;
}

export interface AuthProvidersTable {
  id: string;
  kind: 'oidc' | 'discord';
  name: string;
  issuer: string | null;
  client_id: string;
  secret_id: string;
  enabled: Flag;
  allow_signup: Flag;
  default_role_id: string;
  created_at: number;
}

export interface UserIdentitiesTable {
  id: string;
  user_id: string;
  provider_id: string;
  subject: string;
  label: string;
  created_at: number;
}

/** Short-lived state between two sign-in requests. `id` is the hash of a secret token. */
export interface AuthFlowsTable {
  id: string;
  kind: 'two-factor' | 'provider';
  user_id: string | null;
  provider_id: string | null;
  data: string;
  attempts: number;
  expires_at: number;
}

/** Custom roles only. Built-in roles are defined in `@lavalink-manager/shared`. */
export interface RolesTable {
  id: string;
  name: string;
  description: string;
  permissions: string;
  created_at: number;
}

export interface RoleAssignmentsTable {
  id: string;
  user_id: string;
  role_id: string;
  scope: 'global' | 'host' | 'instance';
  scope_id: string;
}

export interface ApiKeysTable {
  id: string;
  name: string;
  token_hash: string;
  hint: string;
  user_id: string;
  permissions: string;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
}

export interface AuditLogTable {
  id: string;
  at: number;
  actor_type: 'user' | 'api-key' | 'system' | 'anonymous';
  actor_id: string | null;
  actor_name: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  target_name: string | null;
  result: 'success' | 'failure';
  ip: string | null;
  details: string;
}

export interface SecretsTable {
  id: string;
  name: string;
  purpose: string;
  key_id: string;
  wrapped_key: string;
  /** Empty once revoked. */
  ciphertext: string;
  hint: string;
  created_at: number;
  updated_at: number;
  revoked_at: number | null;
}

export interface JobsTable {
  id: string;
  type: string;
  payload: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  /** Only one job per resource can run at a time. A unique index enforces it. */
  resource: string | null;
  attempts: number;
  max_attempts: number;
  progress: number;
  message: string | null;
  error: string | null;
  schedule_id: string | null;
  worker_id: string | null;
  lease_until: number | null;
  created_at: number;
  run_at: number;
  started_at: number | null;
  finished_at: number | null;
}

/** Results of finished steps, so a resumed job does not repeat them. */
export interface JobStepsTable {
  job_id: string;
  name: string;
  result: string;
  finished_at: number;
}

export interface SchedulesTable {
  id: string;
  job_type: string;
  payload: string;
  cron: string;
  enabled: Flag;
  next_run_at: number;
}

export interface IdempotencyKeysTable {
  id: string;
  request_hash: string;
  /** Null while the first request is still running. */
  status: number | null;
  body: string | null;
  created_at: number;
}

export interface SettingsTable {
  key: string;
  value: string;
  updated_at: number;
}

export interface Schema {
  users: UsersTable;
  recovery_codes: RecoveryCodesTable;
  sessions: SessionsTable;
  auth_providers: AuthProvidersTable;
  user_identities: UserIdentitiesTable;
  auth_flows: AuthFlowsTable;
  roles: RolesTable;
  role_assignments: RoleAssignmentsTable;
  api_keys: ApiKeysTable;
  audit_log: AuditLogTable;
  secrets: SecretsTable;
  jobs: JobsTable;
  job_steps: JobStepsTable;
  schedules: SchedulesTable;
  idempotency_keys: IdempotencyKeysTable;
  settings: SettingsTable;
}

export type Db = Kysely<Schema>;
export type Row<T extends keyof Schema> = Selectable<Schema[T]>;
export type NewRow<T extends keyof Schema> = Insertable<Schema[T]>;
