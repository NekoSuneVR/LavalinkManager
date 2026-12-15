import { type Keyring, maskHint, type Redactor } from '@lavalink-manager/crypto';
import { type Db, newId } from '@lavalink-manager/db';
import type { SecretInfo } from '@lavalink-manager/shared';

import { conflict, notFound } from '../errors.js';

/** `totp` belongs to a user account and `instance` to an instance. They are never listed. */
export type SecretPurpose = 'general' | 'sign-in-provider' | 'instance' | 'totp';

const context = (id: string) => `secret:${id}`;

export class Secrets {
  constructor(
    private readonly db: Db,
    private readonly keyring: Keyring,
    private readonly redactor: Redactor,
  ) {}

  #seal(id: string, value: string) {
    this.redactor.register(value);
    const sealed = this.keyring.encrypt(value, context(id));
    return {
      key_id: sealed.keyId,
      wrapped_key: sealed.wrappedKey,
      ciphertext: sealed.ciphertext,
      hint: maskHint(value),
      updated_at: Date.now(),
    };
  }

  async create(db: Db, name: string, purpose: SecretPurpose, value: string): Promise<string> {
    const id = newId();
    const sealed = this.#seal(id, value);
    await db
      .insertInto('secrets')
      .values({ id, name, purpose, ...sealed, created_at: sealed.updated_at, revoked_at: null })
      .execute();
    return id;
  }

  /** For internal use only. Never put the result in a response. */
  async read(id: string): Promise<string> {
    const row = await this.db
      .selectFrom('secrets')
      .selectAll()
      .where('id', '=', id)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    if (!row) throw notFound('Secret');
    const value = this.keyring.decrypt(
      { keyId: row.key_id, wrappedKey: row.wrapped_key, ciphertext: row.ciphertext },
      context(id),
    );
    this.redactor.register(value);
    return value;
  }

  async replace(db: Db, id: string, value: string): Promise<void> {
    await db
      .updateTable('secrets')
      .set({ ...this.#seal(id, value), revoked_at: null })
      .where('id', '=', id)
      .execute();
  }

  /** For secrets that belong to something that is deleted. */
  async remove(db: Db, id: string): Promise<void> {
    await db.deleteFrom('secrets').where('id', '=', id).execute();
  }

  /** Destroys the value but keeps the record. */
  async revoke(db: Db, id: string): Promise<void> {
    const info = await this.get(id, db);
    if (info.usedBy.length > 0) {
      throw conflict('secret_in_use', `This secret is used by ${info.usedBy.join(', ')}`);
    }
    await db
      .updateTable('secrets')
      .set({ ciphertext: '', wrapped_key: '', hint: '', revoked_at: Date.now() })
      .where('id', '=', id)
      .execute();
  }

  async list(db: Db = this.db): Promise<SecretInfo[]> {
    const rows = await db
      .selectFrom('secrets')
      .select(['id', 'name', 'purpose', 'hint', 'created_at', 'updated_at', 'revoked_at'])
      .where('purpose', 'not in', ['totp', 'instance'])
      .orderBy('name')
      .execute();
    const providers = await db.selectFrom('auth_providers').select(['name', 'secret_id']).execute();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      purpose: row.purpose,
      hint: row.hint,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      revokedAt: row.revoked_at,
      usedBy: providers.filter((p) => p.secret_id === row.id).map((p) => `sign-in: ${p.name}`),
    }));
  }

  async get(id: string, db: Db = this.db): Promise<SecretInfo> {
    const secret = (await this.list(db)).find((item) => item.id === id);
    if (!secret) throw notFound('Secret');
    return secret;
  }

  async countOnOldKeys(): Promise<number> {
    const { count } = await this.db
      .selectFrom('secrets')
      .select((eb) => eb.fn.countAll().as('count'))
      .where('revoked_at', 'is', null)
      .where('key_id', '!=', this.keyring.currentKeyId)
      .executeTakeFirstOrThrow();
    return Number(count);
  }

  /** Stops a start with the wrong master key, which would otherwise fail later and unclearly. */
  async assertKeysAvailable(): Promise<void> {
    const rows = await this.db
      .selectFrom('secrets')
      .select('key_id')
      .distinct()
      .where('revoked_at', 'is', null)
      .execute();
    const missing = rows.map((row) => row.key_id).filter((id) => !this.keyring.has(id));
    if (missing.length > 0) {
      throw new Error(
        `Stored secrets need master key ${missing.join(', ')}, which is not configured. Restore the original key in LM_MASTER_KEY or the master key file.`,
      );
    }
  }

  async rewrapAll(): Promise<number> {
    const rows = await this.db
      .selectFrom('secrets')
      .select(['id', 'key_id', 'wrapped_key', 'ciphertext'])
      .where('revoked_at', 'is', null)
      .where('key_id', '!=', this.keyring.currentKeyId)
      .execute();
    for (const row of rows) {
      const sealed = this.keyring.rewrap(
        { keyId: row.key_id, wrappedKey: row.wrapped_key, ciphertext: row.ciphertext },
        context(row.id),
      );
      await this.db
        .updateTable('secrets')
        .set({ key_id: sealed.keyId, wrapped_key: sealed.wrappedKey })
        .where('id', '=', row.id)
        // Skip it if the value was replaced in the meantime.
        .where('wrapped_key', '=', row.wrapped_key)
        .execute();
    }
    return rows.length;
  }
}
