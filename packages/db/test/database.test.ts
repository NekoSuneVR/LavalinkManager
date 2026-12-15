import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Db, migrate, newId, openDatabase } from '../src/index.js';
import { openTestPostgres } from './support.js';

const user = (username: string) => ({
  id: newId(),
  username,
  display_name: username,
  password_hash: null,
  disabled: 0 as const,
  totp_secret_id: null,
  totp_enabled: 0 as const,
  totp_last_step: 0,
  created_at: 1_800_000_000_000,
  last_login_at: null,
});

const job = (resource: string | null, state: 'queued' | 'running') => ({
  id: newId(),
  type: 'test',
  payload: '{}',
  state,
  resource,
  attempts: 0,
  max_attempts: 1,
  progress: 0,
  message: null,
  error: null,
  schedule_id: null,
  worker_id: null,
  lease_until: null,
  created_at: 1,
  run_at: 1,
  started_at: null,
  finished_at: null,
});

describe.each(['sqlite', 'postgres'] as const)('%s', (kind) => {
  let db: Db;

  beforeAll(async () => {
    ({ db } = await (kind === 'sqlite' ? openDatabase(':memory:') : openTestPostgres()));
  }, 60_000);
  afterAll(() => db.destroy());

  it('can run migrations again without changes', async () => {
    await expect(migrate(db)).resolves.toBeUndefined();
  });

  it('returns large times as numbers', async () => {
    const row = user('ada');
    await db.insertInto('users').values(row).execute();
    const found = await db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(found).toEqual(row);
  });

  it('enforces unique usernames and cascading deletes', async () => {
    await expect(db.insertInto('users').values(user('ada')).execute()).rejects.toThrow();
    const owner = user('bob');
    await db.insertInto('users').values(owner).execute();
    await db
      .insertInto('recovery_codes')
      .values({ id: newId(), user_id: owner.id, code_hash: 'x' })
      .execute();
    await db.deleteFrom('users').where('id', '=', owner.id).execute();
    expect(await db.selectFrom('recovery_codes').selectAll().execute()).toEqual([]);
  });

  it('allows one running job per resource', async () => {
    await db.insertInto('jobs').values(job('instance:1', 'running')).execute();
    await db.insertInto('jobs').values(job('instance:1', 'queued')).execute();
    await db.insertInto('jobs').values(job('instance:2', 'running')).execute();
    await db.insertInto('jobs').values(job(null, 'running')).execute();
    await db.insertInto('jobs').values(job(null, 'running')).execute();
    await expect(
      db.insertInto('jobs').values(job('instance:1', 'running')).execute(),
    ).rejects.toThrow();
  });

  it('refuses a database from a newer version', async () => {
    await sql`insert into kysely_migration (name, timestamp) values ('9999-future', '2099')`.execute(
      db,
    );
    await expect(migrate(db)).rejects.toThrow('Database migration failed');
  });
});

describe('SQLite files', () => {
  it('creates missing folders and keeps data', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-db-'));
    try {
      const path = join(dir, 'nested', 'manager.db');
      const first = await openDatabase(path);
      await first.db.insertInto('users').values(user('ada')).execute();
      await first.db.destroy();
      const second = await openDatabase(path);
      expect(second.backupPath).toBeNull();
      expect(await second.db.selectFrom('users').select('username').execute()).toHaveLength(1);
      await second.db.destroy();
      expect(readdirSync(join(dir, 'nested')).filter((f) => f.startsWith('before-'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('newId', () => {
  it('makes valid, unique IDs in creation order', () => {
    const ids = Array.from({ length: 10_000 }, newId);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
    expect(ids[0]).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  });
});
