import type { Keyring, Redactor } from '@lavalink-manager/crypto';
import type { DatabaseKind, Db } from '@lavalink-manager/db';
import type { Logger } from 'pino';

import type { Config } from './config.js';
import type { Events } from './events.js';
import type { Access } from './services/access.js';
import type { Audit } from './services/audit.js';
import type { Jobs } from './services/jobs.js';
import type { Providers } from './services/providers.js';
import type { Secrets } from './services/secrets.js';
import type { Sessions } from './services/sessions.js';
import type { Settings } from './services/settings.js';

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
  readonly audit: Audit;
  readonly jobs: Jobs;
  readonly providers: Providers;
  readonly secrets: Secrets;
  readonly sessions: Sessions;
  readonly settings: Settings;
  readonly startedAt: number;
}
