import { hashToken, randomToken } from '@lavalink-manager/crypto';
import type { Db, Row } from '@lavalink-manager/db';
import type { Provider } from '@lavalink-manager/shared';
import * as client from 'openid-client';
import { z } from 'zod';

import type { Config } from '../config.js';
import { badRequest, notFound } from '../errors.js';
import type { Secrets } from './secrets.js';

const FLOW_MS = 10 * 60_000;
export const CALLBACK_PATH = '/api/v1/auth/providers/callback';

const flowSchema = z.object({
  mode: z.enum(['login', 'link']),
  verifier: z.string(),
  nonce: z.string(),
});
const discordUserSchema = z.object({ id: z.string().regex(/^\d+$/), username: z.string() });

export interface ProviderIdentity {
  readonly provider: Row<'auth_providers'>;
  readonly mode: 'login' | 'link';
  /** User that started linking. Null when signing in. */
  readonly userId: string | null;
  readonly subject: string;
  readonly label: string;
}

/** Plain HTTP is accepted only for a provider on the same machine. */
const isLoopback = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

export function assertIssuerAllowed(issuer: string): void {
  const url = new URL(issuer);
  if (url.protocol !== 'https:' && !isLoopback(url)) {
    throw badRequest('insecure_issuer', 'The issuer URL must use https');
  }
}

export interface DiscordEndpoints {
  readonly authorize: string;
  readonly token: string;
  readonly user: string;
}

const defaultDiscordEndpoints: DiscordEndpoints = {
  authorize: 'https://discord.com/oauth2/authorize',
  token: 'https://discord.com/api/oauth2/token',
  user: 'https://discord.com/api/v10/users/@me',
};

export class Providers {
  constructor(
    private readonly db: Db,
    private readonly secrets: Secrets,
    private readonly config: Config,
    private readonly discord: DiscordEndpoints = defaultDiscordEndpoints,
  ) {}

  get callbackUrl(): string {
    return `${this.config.publicUrl}${CALLBACK_PATH}`;
  }

  toProvider(row: Row<'auth_providers'>): Provider {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      issuer: row.issuer,
      clientId: row.client_id,
      enabled: row.enabled === 1,
      allowSignup: row.allow_signup === 1,
      defaultRoleId: row.default_role_id,
      callbackUrl: this.callbackUrl,
    };
  }

  async #configure(row: Row<'auth_providers'>): Promise<client.Configuration> {
    const secret = await this.secrets.read(row.secret_id);
    if (row.kind === 'discord') {
      const configuration = new client.Configuration(
        {
          issuer: 'https://discord.com',
          authorization_endpoint: this.discord.authorize,
          token_endpoint: this.discord.token,
        },
        row.client_id,
        secret,
      );
      if (isLoopback(new URL(this.discord.token))) {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- only for this machine
        client.allowInsecureRequests(configuration);
      }
      return configuration;
    }
    const issuer = new URL(row.issuer ?? '');
    assertIssuerAllowed(issuer.href);
    return client.discovery(issuer, row.client_id, secret, undefined, {
      timeout: 10,
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- only for this machine
      ...(issuer.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : {}),
    });
  }

  /** Returns the address to open, and a token that must be stored in the browser's cookie. */
  async begin(id: string, mode: 'login' | 'link', userId: string | null) {
    const row = await this.db
      .selectFrom('auth_providers')
      .selectAll()
      .where('id', '=', id)
      .where('enabled', '=', 1)
      .executeTakeFirst();
    if (!row) throw notFound('Sign-in provider');

    const configuration = await this.#configure(row);
    const state = randomToken();
    const flow = {
      mode,
      verifier: client.randomPKCECodeVerifier(),
      nonce: client.randomNonce(),
    };
    await this.db
      .insertInto('auth_flows')
      .values({
        id: hashToken(state),
        kind: 'provider',
        user_id: userId,
        provider_id: id,
        data: JSON.stringify(flow),
        attempts: 0,
        expires_at: Date.now() + FLOW_MS,
      })
      .execute();

    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: this.callbackUrl,
      scope: row.kind === 'discord' ? 'identify' : 'openid profile',
      state,
      code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
      code_challenge_method: 'S256',
      ...(row.kind === 'oidc' ? { nonce: flow.nonce } : {}),
    });
    return { url: url.href, state, maxAgeSeconds: FLOW_MS / 1000 };
  }

  /** `cookieState` proves that the same browser started the flow. */
  async finish(query: string, cookieState: string | undefined): Promise<ProviderIdentity> {
    const url = new URL(`${this.callbackUrl}?${query}`);
    const state = url.searchParams.get('state');
    if (!state || state !== cookieState) {
      throw badRequest('invalid_flow', 'This sign-in attempt is not valid. Start again.');
    }
    // Deleting first makes each attempt usable once.
    const flowRow = await this.db
      .deleteFrom('auth_flows')
      .where('id', '=', hashToken(state))
      .where('kind', '=', 'provider')
      .where('expires_at', '>', Date.now())
      .returningAll()
      .executeTakeFirst();
    const provider = await this.db
      .selectFrom('auth_providers')
      .selectAll()
      .where('id', '=', flowRow?.provider_id ?? '')
      .where('enabled', '=', 1)
      .executeTakeFirst();
    if (!flowRow || !provider) {
      throw badRequest('invalid_flow', 'This sign-in attempt has expired. Start again.');
    }

    const flow = flowSchema.parse(JSON.parse(flowRow.data));
    const configuration = await this.#configure(provider);
    const tokens = await client.authorizationCodeGrant(configuration, url, {
      pkceCodeVerifier: flow.verifier,
      expectedState: state,
      ...(provider.kind === 'oidc' ? { expectedNonce: flow.nonce, idTokenExpected: true } : {}),
    });

    const base = { provider, mode: flow.mode, userId: flowRow.user_id };
    if (provider.kind === 'discord') {
      const response = await client.fetchProtectedResource(
        configuration,
        tokens.access_token,
        new URL(this.discord.user),
        'GET',
      );
      const user = discordUserSchema.parse(await response.json());
      return { ...base, subject: user.id, label: user.username };
    }
    const claims = tokens.claims();
    if (!claims) throw new Error('The provider did not return an ID token');
    const label = [claims.preferred_username, claims.name].find(
      (value): value is string => typeof value === 'string' && value !== '',
    );
    return { ...base, subject: claims.sub, label: (label ?? claims.sub).slice(0, 100) };
  }
}
