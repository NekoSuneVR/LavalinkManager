import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

interface Parameters {
  readonly memory: number;
  readonly passes: number;
  readonly parallelism: number;
}

// OWASP's recommended minimum for Argon2id: 19 MiB, 2 passes. Suits a Raspberry Pi.
const current: Parameters = { memory: 19_456, passes: 2, parallelism: 1 };

const derive = (password: string, nonce: Buffer, parameters: Parameters, tagLength: number) =>
  new Promise<Buffer>((resolve, reject) => {
    argon2(
      'argon2id',
      { message: password.normalize('NFKC'), nonce, tagLength, ...parameters },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      },
    );
  });

const encode = (value: Buffer) => value.toString('base64').replace(/=+$/, '');

/** Returns the standard PHC string, so parameters can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const hash = await derive(password, nonce, current, 32);
  const { memory, passes, parallelism } = current;
  return `$argon2id$v=19$m=${String(memory)},t=${String(passes)},p=${String(parallelism)}$${encode(nonce)}$${encode(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match =
    /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(stored);
  if (!match) return false;
  const [, memory, passes, parallelism, nonce, hash] = match;
  const expected = Buffer.from(hash ?? '', 'base64');
  const actual = await derive(
    password,
    Buffer.from(nonce ?? '', 'base64'),
    { memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism) },
    expected.length,
  );
  return timingSafeEqual(actual, expected);
}
