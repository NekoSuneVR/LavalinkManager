import type { Keyring, Redactor } from '@lavalink-manager/crypto';
import type { DatabaseKind, Db } from '@lavalink-manager/db';
import type { Logger } from 'pino';

import type { Config } from './config.js';
import type { Events } from './events.js';
import type { Access } from './services/access.js';
import type { Agents } from './services/agents.js';
import type { Artifacts } from './services/artifacts.js';
import type { Audit } from './services/audit.js';
import type { Catalogue } from './services/catalogue.js';
import type { HostNetworks } from './services/host-networks.js';
import type { Hosts } from './services/hosts.js';
import type { Instances } from './services/instances.js';
import type { Jobs } from './services/jobs.js';
import type { Lifecycle } from './services/lifecycle.js';
import type { Providers } from './services/providers.js';
import type { Secrets } from './services/secrets.js';
import type { Sessions } from './services/sessions.js';
import type { Settings } from './services/settings.js';
import type { Tickets } from './services/tickets.js';
import type { VersionChecks } from './services/version-checks.js';
import type { Versions } from './services/versions.js';

/** Everything the routes need. Built once in `app.ts`. */
export interface Context {
  readonly config: Config;
  readonly db: Db;
  readonly databaseKind: DatabaseKind;
  readonly keyring: Keyring;
  readonly redactor: Redactor;
  readonly logger: Logger;
  readonly events: Events;
  readonly access: Access;
  readonly agents: Agents;
  readonly artifacts: Artifacts;
  readonly audit: Audit;
  readonly catalogue: Catalogue;
  readonly hosts: Hosts;
  readonly instances: Instances;
  readonly jobs: Jobs;
  readonly lifecycle: Lifecycle;
  readonly networks: HostNetworks;
  readonly providers: Providers;
  readonly secrets: Secrets;
  readonly sessions: Sessions;
  readonly settings: Settings;
  readonly tickets: Tickets;
  readonly versions: Versions;
  readonly versionChecks: VersionChecks;
  readonly startedAt: number;
}
