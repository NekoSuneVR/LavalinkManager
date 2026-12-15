import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** Safe to store in the database. Useless without the master key named by `keyId`. */
export interface EncryptedSecret {
  readonly keyId: string;
  /** Data key encrypted with the master key. */
  readonly wrappedKey: string;
  /** Value encrypted with the data key. */
  readonly ciphertext: string;
}

export class UnknownKeyError extends Error {
  constructor(readonly keyId: string) {
    super(`No master key with ID ${keyId} is configured`);
    this.name = 'UnknownKeyError';
  }
}

function seal(key: Buffer, plaintext: Buffer, context: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString('base64');
}

function open(key: Buffer, sealed: string, context: string): Buffer {
  const data = Buffer.from(sealed, 'base64');
  if (data.length < NONCE_BYTES + TAG_BYTES) throw new Error('Encrypted value is too short');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, NONCE_BYTES), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(data.subarray(-TAG_BYTES));
  return Buffer.concat([decipher.update(data.subarray(NONCE_BYTES, -TAG_BYTES)), decipher.final()]);
}

export const generateMasterKey = (): string => randomBytes(KEY_BYTES).toString('base64');

/**
 * Master keys, newest first. The first encrypts; the rest only decrypt, so that a key can be
 * replaced without losing existing secrets.
 */
export class Keyring {
  readonly currentKeyId: string;
  readonly #keys = new Map<string, Buffer>();

  constructor(encodedKeys: readonly string[]) {
    for (const encoded of encodedKeys) {
      const key = Buffer.from(encoded, 'base64');
      if (key.length !== KEY_BYTES) {
        throw new Error(`Each master key must be ${String(KEY_BYTES)} bytes encoded as base64`);
      }
      this.#keys.set(createHash('sha256').update(key).digest('hex').slice(0, 12), key);
    }
    const [first] = this.#keys.keys();
    if (first === undefined) throw new Error('At least one master key is required');
    this.currentKeyId = first;
  }

  has(keyId: string): boolean {
    return this.#keys.has(keyId);
  }

  #master(keyId: string): Buffer {
    const key = this.#keys.get(keyId);
    if (!key) throw new UnknownKeyError(keyId);
    return key;
  }

  /** `context` identifies the owner of the value. Decryption fails if it differs. */
  encrypt(value: string, context: string): EncryptedSecret {
    const dataKey = randomBytes(KEY_BYTES);
    return {
      keyId: this.currentKeyId,
      wrappedKey: seal(this.#master(this.currentKeyId), dataKey, `key:${context}`),
      ciphertext: seal(dataKey, Buffer.from(value), `value:${context}`),
    };
  }

  decrypt(secret: EncryptedSecret, context: string): string {
    const dataKey = open(this.#master(secret.keyId), secret.wrappedKey, `key:${context}`);
    return open(dataKey, secret.ciphertext, `value:${context}`).toString();
  }

  /** Moves a secret to the current master key without decrypting the value itself. */
  rewrap(secret: EncryptedSecret, context: string): EncryptedSecret {
    const dataKey = open(this.#master(secret.keyId), secret.wrappedKey, `key:${context}`);
    return {
      keyId: this.currentKeyId,
      wrappedKey: seal(this.#master(this.currentKeyId), dataKey, `key:${context}`),
      ciphertext: secret.ciphertext,
    };
  }
}
