import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config.js';
import { acceptJar, resolveInside } from '../src/security/files.js';
import { fetchOutbound, isPublicAddress } from '../src/security/outbound.js';

describe('outbound requests', () => {
  it.each([
    ['8.8.8.8', true],
    ['1.1.1.1', true],
    ['2606:4700:4700::1111', true],
    ['127.0.0.1', false],
    ['10.1.2.3', false],
    ['172.16.0.1', false],
    ['192.168.1.1', false],
    ['169.254.169.254', false],
    ['100.100.1.1', false],
    ['0.0.0.0', false],
    ['::1', false],
    ['::', false],
    ['fe80::1', false],
    ['fd00::1', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:7f00:1', false],
    ['64:ff9b::7f00:1', false],
    ['2002:7f00:1::', false],
    ['not an address', false],
  ])('%s public: %s', (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  let server: Server;
  let port: number;
  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/redirect') {
        response.writeHead(302, { location: `http://localhost:${port}/` }).end();
      } else if (request.url === '/large') {
        response.end(Buffer.alloc(10_000));
      } else {
        response.end(`secret ${String(request.headers['x-token'] ?? 'none')}`);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    ({ port } = server.address() as AddressInfo);
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  it('refuses private addresses, however they are written', async () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]', '2130706433', '0x7f.1', '127.1']) {
      await expect(fetchOutbound(`http://${host}:${port}/`), host).rejects.toThrow(/private/i);
    }
  });

  it('refuses other protocols and credentials in the address', async () => {
    for (const url of ['file:///etc/passwd', 'ftp://example.com/', 'http://a:b@example.com/']) {
      await expect(fetchOutbound(url)).rejects.toMatchObject({ code: 'blocked_address' });
    }
  });

  it('reaches a private host that an administrator allowed', async () => {
    const options = { allowedPrivateHosts: [`127.0.0.1:${port}`] };
    const response = await fetchOutbound(`http://127.0.0.1:${port}/`, {
      ...options,
      headers: { 'x-token': 'abc' },
    });
    expect(response.body.toString()).toBe('secret abc');
    // A redirect is checked again, so it cannot reach a host that is not allowed.
    await expect(fetchOutbound(`http://127.0.0.1:${port}/redirect`, options)).rejects.toThrow(
      /private/i,
    );
    await expect(
      fetchOutbound(`http://127.0.0.1:${port}/large`, { ...options, maxBytes: 1000 }),
    ).rejects.toThrow('too large');
  });

  it('does not send headers to another site after a redirect', async () => {
    const response = await fetchOutbound(`http://127.0.0.1:${port}/redirect`, {
      allowedPrivateHosts: [`127.0.0.1:${port}`, `localhost:${port}`],
      headers: { 'x-token': 'abc' },
    });
    expect(response.body.toString()).toBe('secret none');
  });
});

describe('file paths', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'lm-files-'));
    mkdirSync(join(dir, 'base', 'plugins'), { recursive: true });
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(dir, 'outside', 'secret'), 'x');
    // A junction needs no administrator rights on Windows.
    symlinkSync(join(dir, 'outside'), join(dir, 'base', 'link'), 'junction');
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('accepts paths inside the folder, also new ones', async () => {
    for (const path of ['plugins/a.jar', 'new/deep/file', 'plugins/../plugins', '..dots']) {
      await expect(resolveInside(join(dir, 'base'), path)).resolves.toContain('base');
    }
  });

  it.each([
    '../outside/secret',
    'plugins/../../outside',
    '..',
    '/etc/passwd',
    'C:\\Windows',
    'link/secret',
    'link/new-file',
    'a\0b',
  ])('refuses %j', async (path) => {
    await expect(resolveInside(join(dir, 'base'), path)).rejects.toMatchObject({
      code: 'invalid_path',
    });
  });
});

describe('JAR uploads', () => {
  // The smallest valid parts: a file header and an end record.
  const jar = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.alloc(30),
    Buffer.from([0x50, 0x4b, 0x05, 0x06]),
    Buffer.alloc(18),
  ]);

  it('gives the file a generated name', () => {
    const accepted = acceptJar('..\\..\\evil/My Plugin<1>.jar', jar);
    expect(accepted.fileName).toMatch(/^[\da-f-]{36}\.jar$/);
    expect(accepted.displayName).toBe('My Plugin_1_.jar');
    expect(accepted.sha256).toHaveLength(64);
  });

  it('refuses files that are not JARs, damaged or too large', () => {
    expect(() => acceptJar('a.exe', jar)).toThrow('Only .jar');
    expect(() => acceptJar('a.jar', Buffer.from('#!/bin/sh\necho not a jar file'))).toThrow();
    expect(() => acceptJar('a.jar', jar.subarray(0, 30))).toThrow('damaged');
    expect(() => acceptJar('a.jar', jar, 10)).toThrow('too large');
    expect(() => acceptJar('a.jar', Buffer.alloc(0))).toThrow();
  });
});

describe('configuration', () => {
  it('has safe defaults and clear errors', () => {
    expect(loadConfig({})).toMatchObject({ host: '127.0.0.1', port: 4000 });
    expect(loadConfig({ LM_PUBLIC_URL: 'https://lm.example/path/' }).publicUrl).toBe(
      'https://lm.example',
    );
    expect(() => loadConfig({ LM_PORT: 'abc' })).toThrow(/LM_PORT/);
  });
});
