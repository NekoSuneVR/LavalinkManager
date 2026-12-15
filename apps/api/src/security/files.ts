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
