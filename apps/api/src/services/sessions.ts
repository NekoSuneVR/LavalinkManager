import { hashToken, randomToken } from '@lavalink-manager/crypto';
import { type Db, newId } from '@lavalink-manager/db';

import type { Events } from '../events.js';
import { type Access, parsePermissions, type Principal } from './access.js';

const DAY = 86_400_000;
const IDLE_MS = 3 * DAY;
const MAXIMUM_MS = 14 * DAY;
const TOUCH_MS = 60_000;
/** Dangerous actions need a password or provider check within this time. */
export const FRESH_MS = 10 * 60_000;

export const API_KEY_PREFIX = 'lmk_';

export class Sessions {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly events: Events,
  ) {}

  async create(userId: string, ip: string, userAgent: string): Promise<string> {
    const token = randomToken();
    const now = Date.now();
    await this.db
      .insertInto('sessions')
      .values({
        id: newId(),
        token_hash: hashToken(token),
        user_id: userId,
        created_at: now,
        last_used_at: now,
        expires_at: now + IDLE_MS,
        authenticated_at: now,
        ip,
        user_agent: userAgent.slice(0, 300),
      })
      .execute();
    await this.db
      .updateTable('users')
      .set({ last_login_at: now })
      .where('id', '=', userId)
      .execute();
    return token;
  }

  async fromSession(token: string): Promise<Principal | null> {
    const now = Date.now();
    const row = await this.db
      .selectFrom('sessions')
      .innerJoin('users', 'users.id', 'sessions.user_id')
      .select([
        'sessions.id',
        'sessions.user_id',
        'sessions.created_at',
        'sessions.last_used_at',
        'sessions.expires_at',
        'sessions.authenticated_at',
        'users.username',
      ])
      .where('token_hash', '=', hashToken(token))
      .where('sessions.expires_at', '>', now)
      .where('users.disabled', '=', 0)
      .executeTakeFirst();
    if (!row) return null;

    let expiresAt = row.expires_at;
    if (now - row.last_used_at > TOUCH_MS) {
      expiresAt = Math.min(now + IDLE_MS, row.created_at + MAXIMUM_MS);
      await this.db
        .updateTable('sessions')
        .set({ last_used_at: now, expires_at: expiresAt })
        .where('id', '=', row.id)
        .execute();
    }
    return {
      type: 'user',
      userId: row.user_id,
      name: row.username,
      credentialId: row.id,
      expiresAt,
      authenticatedAt: row.authenticated_at,
      grants: await this.access.grantsOf(row.user_id),
    };
  }

  async fromApiKey(token: string): Promise<Principal | null> {
    if (!token.startsWith(API_KEY_PREFIX)) return null;
    const now = Date.now();
    const row = await this.db
      .selectFrom('api_keys')
      .innerJoin('users', 'users.id', 'api_keys.user_id')
      .select([
        'api_keys.id',
        'api_keys.name',
        'api_keys.user_id',
        'api_keys.permissions',
        'api_keys.expires_at',
        'api_keys.last_used_at',
      ])
      .where('token_hash', '=', hashToken(token))
      .where('users.disabled', '=', 0)
      .where((eb) =>
        eb.or([eb('api_keys.expires_at', 'is', null), eb('api_keys.expires_at', '>', now)]),
      )
      .executeTakeFirst();
    if (!row) return null;
    if (now - (row.last_used_at ?? 0) > TOUCH_MS) {
      await this.db
        .updateTable('api_keys')
        .set({ last_used_at: now })
        .where('id', '=', row.id)
        .execute();
    }
    // A key never has more than its owner has right now.
    const allowed = new Set(parsePermissions(row.permissions));
    const grants = await this.access.grantsOf(row.user_id);
    return {
      type: 'api-key',
      userId: row.user_id,
      name: row.name,
      credentialId: row.id,
      expiresAt: row.expires_at,
      authenticatedAt: 0,
      grants: grants.filter((grant) => allowed.has(grant.permission)),
    };
  }

  async markFresh(sessionId: string): Promise<void> {
    await this.db
      .updateTable('sessions')
      .set({ authenticated_at: Date.now() })
      .where('id', '=', sessionId)
      .execute();
  }

  /** Ends all sessions of a user, except the given one. */
  async revokeAll(db: Db, userId: string, exceptId?: string): Promise<void> {
    let query = db.deleteFrom('sessions').where('user_id', '=', userId);
    if (exceptId !== undefined) query = query.where('id', '!=', exceptId);
    await query.execute();
  }

  async revoke(userId: string, sessionId: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom('sessions')
      .where('id', '=', sessionId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    this.events.emit('accessChanged');
    return result.numDeletedRows > 0n;
  }
}
