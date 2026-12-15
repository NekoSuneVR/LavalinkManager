import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import { badRequest } from '../errors.js';

const outside = () => badRequest('invalid_path', 'The path is outside the allowed folder');

const isInside = (base: string, target: string) => {
  const path = relative(base, target);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};

/**
 * Resolves a user-supplied relative path inside `base`. Also follows links that already exist, so
 * that a link inside the folder cannot lead out of it.
 */
export async function resolveInside(base: string, userPath: string): Promise<string> {
  if (userPath.includes('\0') || isAbsolute(userPath) || /^[a-z]:/i.test(userPath)) throw outside();
  const root = await realpath(base);
  const target = resolve(root, userPath);
  if (!isInside(root, target)) throw outside();

  // Find the closest part that exists, and check where it really is.
  let existing = target;
  for (;;) {
    try {
      if (!isInside(root, await realpath(existing))) throw outside();
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      existing = resolve(existing, '..');
    }
  }
}

export interface AcceptedJar {
  /** Generated name. The uploaded name is only for display. */
  readonly fileName: string;
  readonly displayName: string;
  readonly sha256: string;
}

/** Checks an upload is a plausible JAR. It cannot show that the code inside is safe. */
export function acceptJar(name: string, data: Buffer, maxBytes = 100 * 1024 * 1024): AcceptedJar {
  const displayName = name
    .replace(/^.*[\\/]/, '')
    .replace(/[^\w.+ -]/g, '_')
    .slice(0, 100);
  if (!/\.jar$/i.test(displayName)) throw badRequest('invalid_jar', 'Only .jar files are accepted');
  if (data.length > maxBytes) throw badRequest('invalid_jar', 'The file is too large');
  // Local file header at the start, end-of-central-directory record near the end.
  const tail = data.subarray(-65_557);
  if (data.length < 22 || data.readUInt32LE(0) !== 0x04034b50)
    throw badRequest('invalid_jar', 'The file is not a valid JAR');
  if (tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) < 0)
    throw badRequest('invalid_jar', 'The file is damaged or incomplete');
  return {
    fileName: `${randomUUID()}.jar`,
    displayName,
    sha256: createHash('sha256').update(data).digest('hex'),
  };
}
