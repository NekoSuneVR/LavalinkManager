import { stringify } from 'yaml';

export interface ServerConfigInput {
  readonly port: number;
  /** Address to listen on, inside the container. */
  readonly address: string;
  readonly password: string;
  readonly proxy: {
    readonly host: string;
    readonly port: number;
    readonly user: string;
    readonly password: string | null;
  } | null;
}

/**
 * The first `application.yml` of a new instance. Names are from `application.yml.example` of 4.3.0
 * and 3.7.13 (checked 2026-12-15), and work in both. Everything left out keeps the default of
 * Lavalink.
 */
export function createServerConfig({ port, address, password, proxy }: ServerConfigInput): string {
  return stringify({
    server: { port, address },
    lavalink: {
      server: {
        password,
        sources: {
          // Replaced by a plugin. The built-in source no longer receives updates.
          youtube: false,
          bandcamp: true,
          soundcloud: true,
          twitch: true,
          vimeo: true,
          http: true,
          // Would let every user of the server read files in the container.
          local: false,
        },
        ...(proxy
          ? {
              httpConfig: {
                proxyHost: proxy.host,
                proxyPort: proxy.port,
                ...(proxy.user === '' ? {} : { proxyUser: proxy.user }),
                ...(proxy.password === null ? {} : { proxyPassword: proxy.password }),
              },
            }
          : {}),
      },
    },
    logging: {
      level: { root: 'INFO', lavalink: 'INFO' },
      // Requests can contain account tokens, so only the fact that one came in is logged.
      request: {
        enabled: true,
        includeClientInfo: false,
        includeHeaders: false,
        includeQueryString: false,
        includePayload: false,
      },
    },
  });
}
