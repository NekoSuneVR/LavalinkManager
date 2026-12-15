import { describe, expect, it } from 'vitest';

import {
  encodeBase32,
  generateMasterKey,
  generateTotpSecret,
  hashPassword,
  Keyring,
  maskHint,
  normaliseCode,
  randomCode,
  Redactor,
  totpCode,
  UnknownKeyError,
  verifyPassword,
  verifyTotp,
} from '../src/index.js';

describe('Keyring', () => {
  const oldKey = generateMasterKey();
  const newKey = generateMasterKey();

  it('round-trips a value and never repeats ciphertext', () => {
    const ring = new Keyring([newKey]);
    const first = ring.encrypt('refresh-token ✓', 'secret:1');
    expect(ring.decrypt(first, 'secret:1')).toBe('refresh-token ✓');
    expect(ring.encrypt('refresh-token ✓', 'secret:1').ciphertext).not.toBe(first.ciphertext);
  });

  it('refuses a value moved to another owner, altered or under a different key', () => {
    const ring = new Keyring([newKey]);
    const sealed = ring.encrypt('value', 'secret:1');
    expect(() => ring.decrypt(sealed, 'secret:2')).toThrow();
    const bytes = Buffer.from(sealed.ciphertext, 'base64');
    bytes.writeUInt8(bytes.readUInt8(14) ^ 1, 14);
    const altered = { ...sealed, ciphertext: bytes.toString('base64') };
    expect(() => ring.decrypt(altered, 'secret:1')).toThrow();
    expect(() => new Keyring([oldKey]).decrypt(sealed, 'secret:1')).toThrow(UnknownKeyError);
  });

  it('moves secrets to a new master key', () => {
    const sealed = new Keyring([oldKey]).encrypt('value', 'secret:1');
    const both = new Keyring([newKey, oldKey]);
    expect(both.decrypt(sealed, 'secret:1')).toBe('value');
    const moved = both.rewrap(sealed, 'secret:1');
    expect(new Keyring([newKey]).decrypt(moved, 'secret:1')).toBe('value');
  });

  it('rejects malformed keys', () => {
    expect(() => new Keyring([])).toThrow();
    expect(() => new Keyring(['short'])).toThrow();
  });
});

describe('passwords', () => {
  it('verifies the right password only', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', hash)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
  });
});

describe('TOTP', () => {
  it('matches the RFC 6238 test vectors', () => {
    const secret = encodeBase32(Buffer.from('12345678901234567890'));
    expect(totpCode(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpCode(secret, Math.floor(20000000000 / 30))).toBe('353130');
  });

  it('allows one step of drift and refuses reuse', () => {
    const secret = generateTotpSecret();
    const now = 1_800_000_000_000;
    const step = now / 30_000;
    expect(verifyTotp(secret, totpCode(secret, step), now, 0)).toBe(step);
    expect(verifyTotp(secret, totpCode(secret, step), now, step)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step - 1), now, 0)).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, step - 3), now, 0)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now, 0)).toBeNull();
  });
});

describe('codes', () => {
  it('accepts codes typed without dashes or in lower case', () => {
    const code = randomCode(4);
    expect(code).toMatch(/^([2-9A-Z]{5}-){3}[2-9A-Z]{5}$/);
    expect(normaliseCode(code.toLowerCase().replaceAll('-', ' '))).toBe(code.replaceAll('-', ''));
  });
});

describe('Redactor', () => {
  const redactor = new Redactor();
  redactor.register('hunter2-registered');

  it.each([
    ['value hunter2-registered here', 'hunter2-registered'],
    ['refresh 1//0gAbCdEfGhIjKlMnOpQrStUv', '1//0g'],
    ['GET /youtube/oauth/abc123def HTTP/1.1', 'abc123def'],
    ['GET /youtube/oauth/vr/abc123def HTTP/1.1', 'abc123def'],
    ['Authorization: Bearer abc.def.ghi', 'abc.def.ghi'],
    ['Authorization: youshallnotpass', 'youshallnotpass'],
    ['{"refreshToken":"s3cr3t value","x":1}', 's3cr3t'],
    ['clientSecret=abcdef&x=1', 'abcdef'],
    ['postgres://user:pa55word@db/lm', 'pa55word'],
    ['https://discord.com/api/webhooks/123/AbC-dEf', 'AbC-dEf'],
    ['key lmk_abcdefghijk', 'lmk_abc'],
  ])('cleans %s', (input, secret) => {
    expect(redactor.text(input)).not.toContain(secret);
  });

  it('leaves ordinary text alone', () => {
    const text = 'Lavalink 4.3.0 started on port 2333 in 4.1 seconds';
    expect(redactor.text(text)).toBe(text);
  });

  it('cleans nested objects, errors and cycles', () => {
    const cyclic: Record<string, unknown> = {
      user: 'ada',
      newPassword: 'abc',
      headers: { cookie: 'lm_session=1', host: 'x' },
      error: new Error('failed with token=abc123'),
      hasPassword: true,
    };
    cyclic.self = cyclic;
    const output = JSON.stringify(redactor.value(cyclic));
    expect(output).not.toMatch(/"abc"|lm_session|abc123/);
    expect(output).toContain('ada');
    expect(output).toContain('"hasPassword":true');
  });

  it('shows the end of long credentials only', () => {
    expect(maskHint('abcdefghijklmnop')).toBe('••••mnop');
    expect(maskHint('short')).toBe('••••');
  });
});
