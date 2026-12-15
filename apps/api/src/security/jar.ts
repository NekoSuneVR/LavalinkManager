import { type FileHandle, open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';

import { javaFromClassFile } from '@lavalink-manager/lavalink';

import { badRequest } from '../errors.js';

const inflate = promisify(inflateRaw);

const MAX_DIRECTORY_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 1024 * 1024;
const MAX_COMMENT_BYTES = 65_535;

export interface ServerJar {
  /** Version that the program gives itself. */
  readonly version: string | null;
  /** Lowest Java major version that can start it. */
  readonly java: number | null;
}

interface Entry {
  readonly method: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly offset: number;
}

const damaged = () => badRequest('invalid_jar', 'The file is damaged, or is not a JAR file');

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const { bytesRead, buffer } = await file.read(Buffer.alloc(length), 0, length, position);
  if (bytesRead !== length) throw damaged();
  return buffer;
}

/** Reads the list of files at the end of a ZIP. Sizes are checked, because they can be forged. */
async function readDirectory(file: FileHandle, fileSize: number): Promise<Map<string, Entry>> {
  if (fileSize < 22 || (await readAt(file, 0, 4)).readUInt32LE(0) !== 0x04034b50) throw damaged();
  const tailSize = Math.min(fileSize, 22 + MAX_COMMENT_BYTES);
  const tail = await readAt(file, fileSize - tailSize, tailSize);
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > tail.length) throw damaged();
  const size = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  if (size > MAX_DIRECTORY_BYTES || offset + size > fileSize) throw damaged();

  const directory = await readAt(file, offset, size);
  const entries = new Map<string, Entry>();
  let at = 0;
  while (at + 46 <= directory.length && directory.readUInt32LE(at) === 0x02014b50) {
    const nameLength = directory.readUInt16LE(at + 28);
    entries.set(directory.toString('utf8', at + 46, at + 46 + nameLength), {
      method: directory.readUInt16LE(at + 10),
      compressedSize: directory.readUInt32LE(at + 20),
      size: directory.readUInt32LE(at + 24),
      offset: directory.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
  }
  return entries;
}

async function readEntry(file: FileHandle, entry: Entry | undefined): Promise<Buffer | null> {
  if (!entry || entry.size > MAX_ENTRY_BYTES || entry.compressedSize > MAX_ENTRY_BYTES) return null;
  const head = await readAt(file, entry.offset, 30);
  if (head.readUInt32LE(0) !== 0x04034b50) throw damaged();
  const start = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  const data = await readAt(file, start, entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method !== 8) return null;
  try {
    return await inflate(data, { maxOutputLength: MAX_ENTRY_BYTES });
  } catch {
    throw damaged();
  }
}

/** Long lines of a manifest continue on the next one, after a space. */
const manifestValue = (manifest: string, name: string) =>
  manifest
    .replace(/\r?\n /g, '')
    .split(/\r?\n/)
    .find((line) => line.startsWith(`${name}: `))
    ?.slice(name.length + 2)
    .trim();

/**
 * Checks that a file is a Java program, and reads what it says about itself. Nothing in it is run,
 * and this cannot show that the code is safe.
 */
export async function readServerJar(path: string): Promise<ServerJar> {
  const file = await open(path, 'r');
  try {
    const entries = await readDirectory(file, (await file.stat()).size);
    const manifest = (await readEntry(file, entries.get('META-INF/MANIFEST.MF')))?.toString('utf8');
    if (manifest === undefined) throw damaged();
    const mainClass = manifestValue(manifest, 'Main-Class');
    if (mainClass === undefined) {
      throw badRequest(
        'not_a_server',
        'This JAR cannot be started by itself. If it is a plugin, it belongs to an instance and not here.',
      );
    }

    // Spring Boot, which Lavalink uses, starts the real program from a folder inside.
    const classPath = `${(manifestValue(manifest, 'Start-Class') ?? mainClass).replaceAll('.', '/')}.class`;
    const header =
      (await readEntry(file, entries.get(`BOOT-INF/classes/${classPath}`))) ??
      (await readEntry(file, entries.get(classPath)));
    const properties = (
      await readEntry(file, entries.get('BOOT-INF/classes/app.properties'))
    )?.toString('utf8');
    const version =
      /^version=(.+)$/m.exec(properties ?? '')?.[1]?.trim() ??
      manifestValue(manifest, 'Implementation-Version');
    return {
      version: version !== undefined && /^\w[\w.-]{0,127}$/.test(version) ? version : null,
      java: header ? javaFromClassFile(header) : null,
    };
  } finally {
    await file.close();
  }
}
