import type { Generated, Insertable, Kysely, Selectable } from 'kysely';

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

export interface HostsTable {
  id: string;
  name: string;
  local: Flag;
  /** Last report of its agent. Out of date while the host is offline. */
  report: string | null;
  reported_at: number | null;
  created_at: number;
  /** Ports that the manager may choose from. */
  port_from: Generated<number>;
  port_to: Generated<number>;
}

/** Old agents are kept, so that a revoked key is recognised. A host has at most one in use. */
export interface AgentsTable {
  id: string;
  host_id: string;
  public_key: string;
  version: string;
  remote_address: string | null;
  enrolled_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
}

export interface EnrolmentTokensTable {
  id: string;
  host_id: string;
  token_hash: string;
  created_at: number;
  expires_at: number;
  /** Set once used. The same agent may repeat its request if the answer got lost. */
  agent_id: string | null;
}

/** Added by an administrator. Official Lavalink is defined in code. */
export interface DistributionsTable {
  id: string;
  name: string;
  repository: string | null;
  image: string | null;
  nightly_tag: string | null;
  follows_lavalink: Flag;
  created_at: number;
}

/** Added by an administrator. Discord is defined in code. */
export interface PlatformsTable {
  id: string;
  name: string;
  /** JSON lists. */
  required_plugins: string;
  websocket_paths: string;
  created_at: number;
}

/** What happened when the releases of a distribution were last looked up. */
export interface DistributionChecksTable {
  distribution_id: string;
  state: 'ok' | 'limited' | 'failed';
  /** Lets GitHub answer that nothing changed, which does not count towards its limit. */
  etag: string | null;
  checked_at: number;
  succeeded_at: number | null;
  error: string | null;
  retry_at: number | null;
}

export interface ReleasesTable {
  id: string;
  distribution_id: string;
  version: string;
  tag: string;
  channel: 'stable' | 'prerelease' | 'beta' | 'nightly';
  published_at: number | null;
  notes: string;
  url: string | null;
  withdrawn: Flag;
  images_checked_at: number | null;
  found_at: number;
}

export interface ReleaseImagesTable {
  release_id: string;
  variant: string;
  tag: string;
  digest: string;
  architectures: string;
  java: number | null;
  built_at: number | null;
}

export interface ReleaseFilesTable {
  id: string;
  release_id: string;
  name: string;
  size: number;
  sha256: string | null;
  /** Where to download it. Null for an uploaded file. */
  url: string | null;
  artifact_sha256: string | null;
}

/** Stored JAR files, named after their content. */
export interface ArtifactsTable {
  sha256: string;
  size: number;
  java: number | null;
  created_at: number;
}

export interface InstancesTable {
  id: string;
  host_id: string;
  name: string;
  distribution_id: string;
  variant: string | null;
  /** Set when it follows a channel. Otherwise `pinned_version` is set. */
  channel: ReleasesTable['channel'] | null;
  pinned_version: string | null;
  pinned_digest: string | null;
  created_at: number;
  description: Generated<string>;
  group_id: string | null;
  /** Why it is in maintenance. Null: it is not. */
  maintenance: string | null;
  /** JSON, see `instanceSettingsSchema`. */
  settings: string;
  /** Counts changes, so that a stale edit is refused. */
  revision: Generated<number>;
  /** What people want. What it really does comes from its host. */
  should_run: Generated<Flag>;
  password_secret_id: string | null;
  proxy_secret_id: string | null;
  /** When one of the two passwords last changed. */
  passwords_at: Generated<number>;
  /** The deployment whose container is in use. */
  deployment_id: string | null;
}

export interface InstanceGroupsTable {
  id: string;
  name: string;
  created_at: number;
}

export interface InstanceTagsTable {
  instance_id: string;
  tag: string;
}

/** Docker volumes for folders that survive when a container is replaced. */
export interface InstanceVolumesTable {
  name: string;
  instance_id: string;
  path: string;
}

/** A container that was made for an instance. A failed or replaced one is kept as a record. */
export interface DeploymentsTable {
  id: string;
  instance_id: string;
  job_id: string;
  /** `preparing` ends as `active` or `failed`. An active one becomes `replaced`. */
  state: 'preparing' | 'active' | 'replaced' | 'failed';
  container_name: string;
  container_id: string | null;
  release_version: string;
  release_channel: ReleasesTable['channel'];
  /** JSON: the image or file that runs. */
  run: string;
  /** JSON: all settings at that time, without passwords. */
  settings: string;
  /** Whether Lavalink itself confirmed that it works. */
  verified: Flag;
  created_at: number;
}

/** Docker networks that the manager created. */
export interface NetworksTable {
  id: string;
  host_id: string;
  name: string;
  /** Null until Docker confirmed it. */
  docker_id: string | null;
  subnet: string | null;
  gateway: string | null;
  ipv6: Flag;
  outbound_ipv4: string | null;
  created_at: number;
}

/** Addresses that people added. Those that the agent finds are in the report of the host. */
export interface HostAddressesTable {
  id: string;
  host_id: string;
  address: string;
  kind: 'advertised' | 'nat' | 'outbound';
  note: string;
}

/** Ports that instances use, and those that are reserved for something else. */
export interface PortAllocationsTable {
  id: string;
  host_id: string;
  instance_id: string | null;
  position: number;
  address: string;
  port: number;
  protocol: 'tcp' | 'udp';
  /** Null for the port of Lavalink, whichever that is, and for reservations. */
  container_port: number | null;
  note: string;
}

export interface InstancePlatformsTable {
  instance_id: string;
  platform_id: string;
  position: number;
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
  hosts: HostsTable;
  agents: AgentsTable;
  enrolment_tokens: EnrolmentTokensTable;
  distributions: DistributionsTable;
  distribution_checks: DistributionChecksTable;
  platforms: PlatformsTable;
  releases: ReleasesTable;
  release_images: ReleaseImagesTable;
  release_files: ReleaseFilesTable;
  artifacts: ArtifactsTable;
  instances: InstancesTable;
  instance_platforms: InstancePlatformsTable;
  instance_groups: InstanceGroupsTable;
  instance_tags: InstanceTagsTable;
  instance_volumes: InstanceVolumesTable;
  deployments: DeploymentsTable;
  networks: NetworksTable;
  host_addresses: HostAddressesTable;
  port_allocations: PortAllocationsTable;
}

export type Db = Kysely<Schema>;
export type Row<T extends keyof Schema> = Selectable<Schema[T]>;
export type NewRow<T extends keyof Schema> = Insertable<Schema[T]>;
