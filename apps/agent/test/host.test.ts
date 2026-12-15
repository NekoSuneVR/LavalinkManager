import { describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config.js';
import { classifyAddress, managerConnection } from '../src/network.js';
import { findPortUser, mergePorts, parseSocketTable } from '../src/ports.js';
import { readAddresses } from '../src/report.js';

describe('configuration', () => {
  const load = (LM_MANAGER_URL: string, more = {}) => loadConfig({ LM_MANAGER_URL, ...more });

  it('keeps only the origin of the address', () => {
    expect(load('https://lavalink.example.com/login?x=1').managerUrl).toBe(
      'https://lavalink.example.com',
    );
  });

  it('needs https, except on the same machine or when http was allowed', () => {
    expect(() => load('http://manager.example.com')).toThrow('must start with https');
    expect(() => load('ftp://manager.example.com')).toThrow('Invalid configuration');
    expect(() => loadConfig({})).toThrow('LM_MANAGER_URL');
    expect(load('http://127.0.0.1:4000').privateOnly).toBe(true);
    expect(load('http://localhost:4000').privateOnly).toBe(true);
    expect(load('http://10.0.0.5', { LM_ALLOW_HTTP: 'true' }).privateOnly).toBe(true);
    expect(load('https://manager.example.com').privateOnly).toBe(false);
  });

  it('treats an empty token as no token', () => {
    const config = load('https://a.example.com', { LM_ENROL_TOKEN: ' ', LM_ENROL_TOKEN_FILE: '' });
    expect(config.token).toBeUndefined();
    expect(config.tokenFile).toBeUndefined();
  });

  it('never uses http to a public address, even when http was allowed', async () => {
    expect(() => managerConnection('http://93.184.216.34', true)).toThrow('needs https');
    expect(managerConnection('https://93.184.216.34', false)).toEqual({});
    expect(() => managerConnection('http://100.101.102.103', true)).not.toThrow();
    const { lookup } = managerConnection('http://localhost', true);
    const address = await new Promise((resolve, reject) => {
      lookup?.('localhost', {}, (error, found) => {
        if (error) reject(error);
        else resolve(found);
      });
    });
    expect(['127.0.0.1', '::1']).toContain(address);
  });
});

describe('addresses', () => {
  it.each([
    ['eth0', '203.0.113.7', 'public'],
    ['eth0', '2a01:4f8::1', 'public'],
    ['eth0', '10.0.0.5', 'private'],
    ['eth0', '172.20.1.1', 'private'],
    ['eth0', '192.168.1.10', 'private'],
    ['eth0', 'fd00::1', 'private'],
    ['tailscale0', '100.101.102.103', 'tailscale'],
    ['tailscale0', 'fd7a:115c:a1e0::1', 'tailscale'],
    // The same range is used by providers for carrier NAT.
    ['eth0', '100.101.102.103', 'private'],
    ['eth0', 'fe80::1', 'link-local'],
    ['docker0', '172.17.0.1', 'docker'],
    ['br-1a2b3c', '172.18.0.1', 'docker'],
    ['lo', '127.0.0.1', null],
    ['lo', '::1', null],
  ])('%s %s is %s', (name, address, kind) => {
    expect(classifyAddress(name, address)).toBe(kind);
  });

  it('lists addresses with their interface, and leaves out loopback', () => {
    const base = { netmask: '', mac: '', cidr: null };
    const found = readAddresses({
      lo: [{ ...base, address: '127.0.0.1', family: 'IPv4', internal: true }],
      eth0: [
        { ...base, address: '10.0.0.5', family: 'IPv4', internal: false },
        { ...base, address: 'fe80::1', family: 'IPv6', internal: false, scopeid: 2 },
      ],
    });
    expect(found).toEqual([
      { address: '10.0.0.5', family: 'ipv4', interface: 'eth0', kind: 'private' },
      { address: 'fe80::1', family: 'ipv6', interface: 'eth0', kind: 'link-local' },
    ]);
  });
});

describe('ports', () => {
  // Copied from the format of a Linux 6 kernel.
  const tcp = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:0CEA 00000000:0000 0A 00000000:00000000 00:00000000 00000000   999        0 21000 1
   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 21001 1
   2: 0500000A:0016 0900000A:D431 01 00000000:00000000 02:000A7214 00000000     0        0 21002 2
`;
  const tcp6 = `  sl  local_address                         remote_address                        st tx_queue
   0: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000
   1: 00000000000000000000000001000000:0CEB 00000000000000000000000000000000:0000 0A 00000000
   2: 0000000000000000FFFF00000100007F:1F91 00000000000000000000000000000000:0000 0A 00000000
   3: B80D0120000000000000000001000000:01BB 00000000000000000000000000000000:0000 0A 00000000
`;
  const udp = `   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout
  10: 3500007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000   101        0
  11: 0500000A:D431 08080808:0035 01 00000000:00000000 00:00000000 00000000   101        0
`;

  it('reads listening ports from the tables of the kernel', () => {
    const none = { container: null };
    expect(parseSocketTable(tcp, 'tcp')).toEqual([
      { protocol: 'tcp', address: '127.0.0.1', port: 3306, ...none },
      { protocol: 'tcp', address: '0.0.0.0', port: 22, ...none },
    ]);
    expect(parseSocketTable(tcp6, 'tcp')).toEqual([
      { protocol: 'tcp', address: '::', port: 8080, ...none },
      { protocol: 'tcp', address: '::1', port: 3307, ...none },
      { protocol: 'tcp', address: '127.0.0.1', port: 8081, ...none },
      { protocol: 'tcp', address: '2001:db8::1', port: 443, ...none },
    ]);
    expect(parseSocketTable(udp, 'udp')).toEqual([
      { protocol: 'udp', address: '127.0.0.53', port: 53, ...none },
    ]);
    expect(parseSocketTable('', 'tcp')).toEqual([]);
  });

  it('adds the container to a port, and ports that only Docker knows', () => {
    const sockets = parseSocketTable(tcp, 'tcp');
    const container = (name: string, IP: string, PublicPort: number) => ({
      Id: 'a'.repeat(64),
      Names: [`/${name}`],
      Image: 'x',
      State: 'running',
      Status: 'Up',
      Labels: {},
      Ports: [
        { IP, PrivatePort: 80, PublicPort, Type: 'tcp' },
        { PrivatePort: 81, Type: 'tcp' },
      ],
    });
    const ports = mergePorts(sockets, [
      container('database', '127.0.0.1', 3306),
      container('web', '10.0.0.5', 8000),
    ]);
    expect(ports).toEqual([
      { protocol: 'tcp', address: '0.0.0.0', port: 22, container: null },
      { protocol: 'tcp', address: '127.0.0.1', port: 3306, container: 'database' },
      { protocol: 'tcp', address: '10.0.0.5', port: 8000, container: 'web' },
    ]);
  });

  it.each([
    ['0.0.0.0', '127.0.0.1', true],
    ['127.0.0.1', '0.0.0.0', true],
    ['127.0.0.1', '10.0.0.5', false],
    ['::', '10.0.0.5', true],
    ['10.0.0.5', '::', true],
    ['0.0.0.0', '::1', false],
    ['::1', '::1', true],
  ])('a port on %s blocks the same port on %s: %s', (taken, wanted, blocks) => {
    const used = [{ protocol: 'tcp', address: taken, port: 2333, container: null }] as const;
    const find = (more = {}) =>
      findPortUser(used, { protocol: 'tcp', address: wanted, port: 2333, ...more });
    expect(find() !== undefined).toBe(blocks);
    expect(find({ port: 2334 })).toBeUndefined();
    expect(find({ protocol: 'udp' })).toBeUndefined();
  });
});
