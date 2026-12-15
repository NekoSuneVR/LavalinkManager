import { hashToken, normaliseCode, verifyTotp } from '@lavalink-manager/crypto';
import type { Row } from '@lavalink-manager/db';

import type { Context } from '../context.js';

/**
 * Checks an authenticator or recovery code, and marks it as used. Both updates are conditional, so
 * the same code cannot be used by two requests at once.
 */
export async function useSecondFactor(
  { db, secrets }: Context,
  user: Row<'users'>,
  code: string,
): Promise<'totp' | 'recovery-code' | null> {
  if (user.totp_enabled !== 1 || user.totp_secret_id === null) return null;

  const digits = code.replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) {
    const secret = await secrets.read(user.totp_secret_id);
    const step = verifyTotp(secret, digits, Date.now(), user.totp_last_step);
    if (step === null) return null;
    const used = await db
      .updateTable('users')
      .set({ totp_last_step: step })
      .where('id', '=', user.id)
      .where('totp_last_step', '<', step)
      .executeTakeFirst();
    return used.numUpdatedRows === 1n ? 'totp' : null;
  }

  const deleted = await db
    .deleteFrom('recovery_codes')
    .where('user_id', '=', user.id)
    .where('code_hash', '=', hashToken(normaliseCode(code)))
    .executeTakeFirst();
  return deleted.numDeletedRows === 1n ? 'recovery-code' : null;
}
