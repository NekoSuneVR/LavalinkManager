import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';

export interface AgentKey {
  /** SPKI in base64. Safe to share. */
  readonly publicKey: string;
  /** PKCS #8 in base64. Never leaves the host. */
  readonly privateKey: string;
}

const encoded = (data: Buffer) => data.toString('base64');

export function generateAgentKey(): AgentKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey: encoded(publicKey.export({ type: 'spki', format: 'der' })),
    privateKey: encoded(privateKey.export({ type: 'pkcs8', format: 'der' })),
  };
}

const readPublicKey = (publicKey: string) => {
  const key = createPublicKey({
    key: Buffer.from(publicKey, 'base64'),
    type: 'spki',
    format: 'der',
  });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Not an Ed25519 key');
  return key;
};

/** Returns the key in its one standard form, or null if it is not a usable Ed25519 key. */
export function parseAgentPublicKey(publicKey: string): string | null {
  try {
    return encoded(readPublicKey(publicKey).export({ type: 'spki', format: 'der' }));
  } catch {
    return null;
  }
}

export function signProof(privateKey: string, text: string): string {
  const key = createPrivateKey({
    key: Buffer.from(privateKey, 'base64'),
    type: 'pkcs8',
    format: 'der',
  });
  return encoded(sign(null, Buffer.from(text), key));
}

export function verifyProof(publicKey: string, text: string, signature: string): boolean {
  try {
    const bytes = Buffer.from(signature, 'base64');
    return verify(null, Buffer.from(text), readPublicKey(publicKey), bytes);
  } catch {
    return false;
  }
}

/** Short enough to compare by eye, for example `3f9a 01bc 77d2 e650`. */
export const keyFingerprint = (publicKey: string): string =>
  createHash('sha256')
    .update(Buffer.from(publicKey, 'base64'))
    .digest('hex')
    .slice(0, 16)
    .replace(/(.{4})(?!$)/g, '$1 ');
