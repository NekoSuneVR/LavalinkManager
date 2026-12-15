import { PGlite } from '@electric-sql/pglite';
import { PGliteDialect } from 'kysely';
import pg from 'pg';

import { createDb, migrate, newId, type OpenDatabase, openDatabase } from '../src/index.js';

/**
 * Opens an empty, migrated PostgreSQL database. Uses the server in `LM_TEST_POSTGRES_URL` if it is
 * set, as in CI. Otherwise it uses PGlite, which is PostgreSQL inside this process.
 */
export async function openTestPostgres(): Promise<OpenDatabase> {
  const server = process.env.LM_TEST_POSTGRES_URL;
  if (!server) {
    const db = createDb(new PGliteDialect({ pglite: new PGlite() }));
    await migrate(db);
    return { db, kind: 'postgres', backupPath: null };
  }
  const name = `lm_test_${newId().replaceAll('-', '')}`;
  const client = new pg.Client(server);
  await client.connect();
  await client.query(`create database ${name}`);
  await client.end();
  const url = new URL(server);
  url.pathname = `/${name}`;
  return openDatabase(url.href);
}
