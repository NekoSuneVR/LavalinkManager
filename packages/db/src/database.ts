import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import SqliteDatabase from 'better-sqlite3';
import { type Dialect, Kysely, PostgresDialect, SqliteDialect } from 'kysely';
import { type Migration, Migrator } from 'kysely/migration';
import pg from 'pg';

import { core } from './migrations/0001-core.js';
import { hosts } from './migrations/0002-hosts.js';
import { versions } from './migrations/0003-versions.js';
import { instances } from './migrations/0004-instances.js';
import type { Db, Schema } from './schema.js';

export type DatabaseKind = 'sqlite' | 'postgres';

export interface OpenDatabase {
  readonly db: Db;
  readonly kind: DatabaseKind;
  /** Backup made before a migration, if one was needed and supported. */
  readonly backupPath: string | null;
}

const migrations: Record<string, Migration> = {
  '0001-core': core,
  '0002-hosts': hosts,
  '0003-versions': versions,
  '0004-instances': instances,
};

const createMigrator = (db: Db) =>
  new Migrator({ db, provider: { getMigrations: () => Promise.resolve(migrations) } });

/**
 * Applies pending migrations. Refuses a database from a newer version, because it contains
 * migrations this version does not know.
 */
export async function migrate(db: Db): Promise<void> {
  const { error } = await createMigrator(db).migrateToLatest();
  if (error !== undefined) throw new Error('Database migration failed', { cause: error });
}

export const createDb = (dialect: Dialect): Db => new Kysely<Schema>({ dialect });

async function openSqlite(path: string): Promise<OpenDatabase> {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const sqlite = new SqliteDatabase(path);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const db = createDb(new SqliteDialect({ database: sqlite }));
  let backupPath: string | null = null;
  const infos = await createMigrator(db).getMigrations();
  const hasData = infos.some((info) => info.executedAt !== undefined);
  if (hasData && infos.some((info) => info.executedAt === undefined)) {
    backupPath = join(
      dirname(path),
      `before-migration-${new Date().toISOString().replace(/[:.]/g, '-')}.db`,
    );
    await sqlite.backup(backupPath);
  }
  await migrate(db);
  return { db, kind: 'sqlite', backupPath };
}

async function openPostgres(url: string): Promise<OpenDatabase> {
  // Times are stored as int8, which pg returns as text by default. They fit a JS number.
  const types = {
    getTypeParser: ((oid: Parameters<typeof pg.types.getTypeParser>[0], format: 'text') =>
      oid === pg.types.builtins.INT8
        ? Number
        : (pg.types.getTypeParser(oid, format) as unknown)) as typeof pg.types.getTypeParser,
  };
  const db = createDb(
    new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 10, types }) }),
  );
  await migrate(db);
  return { db, kind: 'postgres', backupPath: null };
}

/** `url` is a `postgres://` address, or the path of a SQLite file. */
export const openDatabase = (url: string): Promise<OpenDatabase> =>
  /^postgres(ql)?:\/\//.test(url) ? openPostgres(url) : openSqlite(url);
