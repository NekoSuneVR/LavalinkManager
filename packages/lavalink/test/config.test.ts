import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { createServerConfig } from '../src/index.js';

const input = { port: 2333, address: '0.0.0.0', password: 'a-long-password', proxy: null };

describe('the first configuration', () => {
  it('is safe by default', () => {
    const config = parse(createServerConfig(input)) as {
      lavalink: { server: Record<string, unknown> };
      logging: { request: Record<string, unknown> };
    };
    expect(config).toMatchObject({
      server: { port: 2333, address: '0.0.0.0' },
      lavalink: {
        server: { password: 'a-long-password', sources: { youtube: false, local: false } },
      },
      logging: { request: { includePayload: false, includeQueryString: false } },
    });
    expect(config.lavalink.server).not.toHaveProperty('ratelimit');
    expect(config.lavalink.server).not.toHaveProperty('httpConfig');
  });

  it.each(['# not a comment', '123456789012', 'a: "b" \\ {c}', "'quoted'", '*&!%@`'])(
    'keeps the password %s as it is',
    (password) => {
      const config: unknown = parse(createServerConfig({ ...input, password }));
      expect(config).toMatchObject({ lavalink: { server: { password } } });
    },
  );

  it('sends requests through a proxy', () => {
    const proxy = { host: 'proxy.example.com', port: 3128, user: 'me', password: 'secret' };
    expect(parse(createServerConfig({ ...input, proxy }))).toMatchObject({
      lavalink: {
        server: {
          httpConfig: {
            proxyHost: 'proxy.example.com',
            proxyPort: 3128,
            proxyUser: 'me',
            proxyPassword: 'secret',
          },
        },
      },
    });
    const open = createServerConfig({ ...input, proxy: { ...proxy, user: '', password: null } });
    expect(open).not.toContain('proxyUser');
    expect(open).not.toContain('proxyPassword');
  });
});
