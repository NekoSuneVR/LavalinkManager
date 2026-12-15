import { createHash, randomBytes, randomInt } from 'node:crypto';

/** 256 random bits. Strong enough that a fast hash is safe for storage. */
export const randomToken = (): string => randomBytes(32).toString('base64url');

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

// No 0, O, 1, I or L, because people type these codes.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** For example `7KQ2M-XW4PN-...`. Each group carries about 25 bits. */
export function randomCode(groups: number): string {
  return Array.from({ length: groups }, () =>
    Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''),
  ).join('-');
}

/** Lets a code be typed in lower case, or without dashes. */
export const normaliseCode = (code: string): string => code.toUpperCase().replace(/[^0-9A-Z]/g, '');
