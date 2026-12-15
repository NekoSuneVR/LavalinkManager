# Database

SQLite is the default. PostgreSQL is optional. Both use the same Kysely queries and run the same tests ([decision 3](decisions/0003-database.md)). The access, hosts, versions, secrets and jobs tables exist, and those of instances, and their exact columns are in [`schema.ts`](../packages/db/src/schema.ts). The others are planned.

## Conventions

- IDs are UUIDv7 text, which sorts by creation time.
- Times are UTC milliseconds stored as integers.
- JSON is stored as text and validated with Zod when read and written.
- Platform, guild and user IDs are text, because formats differ between platforms.
- Secrets appear in other tables only as a `secret_id`.
- SQLite runs with WAL, foreign keys on and a busy timeout.
- Tables with concurrent edits have a `revision` number. A stale edit is rejected instead of overwriting newer work.

## Tables

### Access (built)

| Table              | Purpose                                                              |
| ------------------ | -------------------------------------------------------------------- |
| `users`            | Account, password hash, status, reference to the two-factor secret   |
| `recovery_codes`   | Hashed single-use codes                                              |
| `sessions`         | Hashed token, expiry, last use, last time the person proved identity |
| `auth_providers`   | OIDC and Discord settings                                            |
| `user_identities`  | Links between users and providers                                    |
| `auth_flows`       | Short-lived state between two sign-in steps                          |
| `roles`            | Custom roles and their permissions. Built-in ones are in code.       |
| `role_assignments` | User, role, and optional host or instance scope                      |
| `api_keys`         | Hashed key, permissions, expiry                                      |
| `audit_log`        | Append-only record of actions                                        |

### Hosts (built, except the last two)

| Table              | Purpose                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `hosts`            | Name, last report and its time. Whether a host is online is known only in memory.                         |
| `agents`           | Public key, version, last address, last seen and revoked time. An index allows one active agent per host. |
| `enrolment_tokens` | Hashed single-use tokens with expiry                                                                      |
| `host_addresses`   | Addresses added by hand. Discovered ones are in the report.                                               |
| `port_allocations` | Host, address, port, protocol, instance or reservation                                                    |

A unique index stops two instances taking the same address and port. Overlap with wildcards (`0.0.0.0`, `::`) is checked in the transaction, because a plain index cannot express it.

### Instances (all but `config_revisions` built)

| Table                              | Purpose                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `instances`                        | Host, name, group, software, settings as JSON, revision, maintenance, and which deployment is active |
| `instance_platforms`               | Platforms served, one row each                                                                       |
| `instance_groups`, `instance_tags` | Organisation. Node priority follows with clusters.                                                   |
| `instance_volumes`                 | Docker volume for each stored folder, kept when the folder is removed from the settings              |
| `networks`                         | Docker networks that the manager created                                                             |
| `config_revisions`                 | Full YAML with secret references, author, reason, applied time                                       |
| `deployments`                      | Each container made, with a copy of its settings, version and digest, used for rollback              |

### Distributions, platforms and plugins

Everything about plugins is planned.

| Table                                          | Purpose                                                          |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| `distributions`, `platforms`                   | Administrator-defined entries. Built-in ones are in code.        |
| `distribution_checks`                          | Last check of each build: result, ETag, and when to try again    |
| `releases`                                     | Versions with notes, channel, and whether they were withdrawn    |
| `release_images`                               | Digest, processors and Java of each image variant                |
| `release_files`                                | JAR files of a version, from the project or uploaded             |
| `plugin_sources`, `plugins`, `plugin_versions` | Approved repositories and discovered plugins                     |
| `instance_plugins`                             | Installed version, pin, enabled state                            |
| `artifacts`                                    | Uploaded JARs by SHA-256. The files are in `LM_ARTIFACT_FOLDER`. |
| `compatibility_findings`                       | Status, evidence link, last checked time                         |

### Sources and secrets

Only `secrets` is built.

| Table              | Purpose                                                         |
| ------------------ | --------------------------------------------------------------- |
| `secrets`          | Ciphertext, wrapped data key, key version, purpose, masked hint |
| `linked_accounts`  | Provider, label, status, `secret_id`, expiry                    |
| `instance_sources` | Source settings and assigned account per instance               |
| `source_checks`    | Latest search, metadata and playback results                    |

### Operations

`jobs`, `job_steps`, `schedules`, `idempotency_keys` and `settings` are built. A unique index on running jobs allows one per resource, so there is no separate table for locks.

| Table                                                          | Purpose                                        |
| -------------------------------------------------------------- | ---------------------------------------------- |
| `jobs`, `job_steps`                                            | Queue, leases, progress and results            |
| `schedules`                                                    | Repeating jobs and their next run time         |
| `idempotency_keys`                                             | Answers to repeat when a request is sent twice |
| `update_policies`, `maintenance_windows`                       | Global defaults and overrides                  |
| `update_history`                                               | From, to, result, rollback reason              |
| `metrics_raw`, `metrics_hourly`                                | Recent samples and hourly summaries            |
| `health_events`                                                | State changes, crashes and recoveries          |
| `backups`, `backup_targets`                                    | Contents, checksum, encryption, location       |
| `notifications`, `notification_channels`, `notification_rules` | Delivery, history, deduplication               |
| `settings`                                                     | Global settings                                |

## Retention

A daily job deletes old rows in small batches. Every period can be changed. So far this covers finished jobs and the audit log.

| Data                    | Default                                                |
| ----------------------- | ------------------------------------------------------ |
| Raw metrics             | 48 hours                                               |
| Hourly metrics          | 90 days                                                |
| Finished jobs           | 30 days                                                |
| Notifications           | 90 days                                                |
| Audit log               | 1 year                                                 |
| Configuration revisions | Latest 50 per instance, plus any that a rollback needs |

Container logs are stored as rotated files, not in the database.

## Migrations

- Migrations only move forward. They run at startup, inside a transaction where the database allows it.
- The database is backed up before any migration runs.
- An older manager refuses to open a newer database. Rolling back a dashboard update therefore restores the backup when the schema changed, and loses changes made since.

## Backup and restore

SQLite is copied with its online backup API, because copying the live file can produce a corrupt copy. PostgreSQL uses `pg_dump`. The master key is not included in either, and must be kept separately.
