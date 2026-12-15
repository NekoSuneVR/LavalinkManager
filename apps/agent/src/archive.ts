import { createHash } from 'node:crypto';

import { OperationError } from './errors.js';

/** Docker accepts files for a container only as a tar archive. This writes the small part needed. */

interface Owner {
  readonly uid: number;
  readonly gid: number;
}
export interface ArchiveFile {
  /** Full path in the container. */
  readonly path: string;
  readonly size: number;
  readonly sha256?: string;
  readonly open: () => Promise<AsyncIterable<Buffer>>;
}

const BLOCK = 512;

const octal = (value: number, length: number) => `${value.toString(8).padStart(length - 1, '0')}\0`;

/** One header in the ustar format of POSIX. */
export function tarHeader(
  name: string,
  { size, mode, owner, folder }: { size: number; mode: number; owner: Owner; folder: boolean },
): Buffer {
  const header = Buffer.alloc(BLOCK);
  if (Buffer.byteLength(name) > 100) throw new Error('This path is too long for the archive');
  header.write(name, 0);
  header.write(octal(mode, 8), 100);
  header.write(octal(owner.uid, 8), 108);
  header.write(octal(owner.gid, 8), 116);
  header.write(octal(size, 12), 124);
  header.write(octal(Math.floor(Date.now() / 1000), 12), 136);
  // The checksum counts its own field as spaces.
  header.fill(' ', 148, 156);
  header.write(folder ? '5' : '0', 156);
  header.write('ustar\x0000', 257, 'latin1');
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return header;
}

/**
 * Streams the archive, so that a large JAR file is never in memory as a whole. Fails at the end of
 * a file that is not what it should be. The container must then not be started.
 */
export async function* tarArchive(
  folders: readonly string[],
  files: readonly ArchiveFile[],
  owner: Owner | null,
): AsyncGenerator<Buffer> {
  const user = owner ?? { uid: 0, gid: 0 };
  for (const path of folders) {
    // Without a known user, the folder has to be open for everybody in the container.
    const mode = owner ? 0o750 : 0o777;
    yield tarHeader(`${path.slice(1)}/`, { size: 0, mode, owner: user, folder: true });
  }
  for (const { path, size, sha256, open } of files) {
    const mode = owner ? 0o640 : 0o644;
    yield tarHeader(path.slice(1), { size, mode, owner: user, folder: false });
    const hash = createHash('sha256');
    let written = 0;
    for await (const chunk of await open()) {
      written += chunk.length;
      if (written > size) break;
      hash.update(chunk);
      yield chunk;
    }
    if (written !== size || (sha256 !== undefined && hash.digest('hex') !== sha256)) {
      throw new OperationError(
        'failed',
        'The file from the manager is not complete or was changed',
      );
    }
    if (size % BLOCK !== 0) yield Buffer.alloc(BLOCK - (size % BLOCK));
  }
  yield Buffer.alloc(BLOCK * 2);
}
