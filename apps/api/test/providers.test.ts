import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type Client,
  createTestApp,
  createUser,
  enableTwoFactor,
  type TestApp,
} from './helpers.js';

interface Person {
  readonly sub: string;
  readonly name: string;
}

/** A small OIDC and Discord server that checks client credentials and PKCE. */
async function fakeProvider() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { person: Person; challenge: string; nonce: string | null }>();
  const state = { wrongNonce: false };
  let issuer = '';

  const readBody = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return new URLSearchParams(Buffer.concat(chunks).toString());
  };
  const server: Server = createServer((request, response) => {
    const answer = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const handle = async () => {
      const { pathname } = new URL(request.url ?? '/', issuer);
      if (pathname === '/.well-known/openid-configuration') {
        answer(200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
        });
      } else if (pathname === '/jwks') {
        answer(200, { keys: [jwk] });
      } else if (pathname === '/token') {
        const form = await readBody(request);
        const grant = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        const challenge = createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url');
        if (form.get('client_secret') !== 'the-client-secret' || grant?.challenge !== challenge) {
          answer(400, { error: 'invalid_grant' });
          return;
        }
        const idToken =
          grant.nonce === null
            ? {}
            : {
                id_token: await new SignJWT({
                  nonce: state.wrongNonce ? 'other' : grant.nonce,
                  preferred_username: grant.person.name,
                })
                  .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
                  .setIssuer(issuer)
                  .setAudience('client-1')
                  .setSubject(grant.person.sub)
                  .setIssuedAt()
                  .setExpirationTime('5m')
                  .sign(privateKey),
              };
        answer(200, { access_token: grant.person.sub, token_type: 'Bearer', ...idToken });
      } else if (pathname === '/users/@me') {
        const id = (request.headers.authorization ?? '').replace('Bearer ', '');
        answer(200, { id, username: 'discord.person' });
      } else {
        answer(404, {});
      }
    };
    handle().catch(() => {
      answer(500, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
    /** Approves a request as the given person, and returns the query for the callback. */
    approve(address: string, person: Person): string {
      const query = new URL(address).searchParams;
      const code = `code-${codes.size}-${Math.random()}`;
      codes.set(code, {
        person,
        challenge: query.get('code_challenge') ?? '',
        nonce: query.get('nonce'),
      });
      return new URLSearchParams({ code, state: query.get('state') ?? '' }).toString();
    },
  };
}

describe('sign-in providers', () => {
  let fake: Awaited<ReturnType<typeof fakeProvider>>;
  let test: TestApp;
  let owner: Client;
  let oidcId: string;

  const details = {
    clientId: 'client-1',
    clientSecret: 'the-client-secret',
    enabled: true,
    allowSignup: false,
    defaultRoleId: 'read-only',
  };

  beforeAll(async () => {
    fake = await fakeProvider();
    test = await createTestApp('sqlite', {
      discordEndpoints: {
        authorize: `${fake.issuer}/authorize`,
        token: `${fake.issuer}/token`,
        user: `${fake.issuer}/users/@me`,
      },
    });
    owner = await test.signedIn('ada');
    const created = await owner.post('/sign-in-providers', {
      ...details,
      kind: 'oidc',
      name: 'Zitadel',
      issuer: fake.issuer,
    });
    expect(created.status, created.text).toBe(201);
    expect(created.text).not.toContain('the-client-secret');
    oidcId = created.body.id as string;
  });
  afterAll(async () => {
    await test.app.close();
    await fake.close();
  });

  const start = (client: Client, mode = 'login', id = oidcId) =>
    client.post(`/auth/providers/${id}/start`, { mode });
  /** Runs the whole flow and returns where the browser ends up. */
  const signIn = async (client: Client, person: Person, mode = 'login', id = oidcId) => {
    const query = fake.approve((await start(client, mode, id)).body.url as string, person);
    const callback = await client.get(`/auth/providers/callback?${query}`);
    return String(callback.headers.location).replace('http://localhost:3000', '');
  };

  it('refuses unknown people unless sign-up is allowed', async () => {
    const client = test.client();
    const person = { sub: 'u1', name: 'Grace Hopper!' };
    expect(await signIn(client, person)).toBe('/login?error=not_linked');
    expect((await client.get('/auth/me')).status).toBe(401);

    await owner.patch(`/sign-in-providers/${oidcId}`, { allowSignup: true });
    expect(await signIn(client, person)).toBe('/');
    const me = await client.get('/auth/me');
    expect(me.body).toMatchObject({ username: 'gracehopper', hasPassword: false });
    expect(me.body.permissions).not.toContain('users.read');

    // The same person gets the same account. Another one with that name gets a new one.
    const again = test.client();
    await signIn(again, person);
    expect((await again.get('/auth/me')).body.id).toBe(me.body.id);
    const other = test.client();
    await signIn(other, { sub: 'u2', name: 'GraceHopper' });
    expect((await other.get('/auth/me')).body.username).toBe('gracehopper-2');
    await owner.patch(`/sign-in-providers/${oidcId}`, { allowSignup: false });
  });

  it('never signs in to an existing account by its name', async () => {
    const client = test.client();
    expect(await signIn(client, { sub: 'attacker', name: 'ada' })).toBe('/login?error=not_linked');
  });

  it('refuses a callback from another browser, or a second use', async () => {
    const victim = test.client();
    const attacker = test.client();
    const query = fake.approve((await start(attacker)).body.url as string, {
      sub: 'u1',
      name: 'x',
    });
    const crossed = await victim.get(`/auth/providers/callback?${query}`);
    expect(crossed.headers.location).toContain('/login?error=invalid_flow');
    expect((await victim.get('/auth/me')).status).toBe(401);

    const flow = attacker.cookies.get('lm_flow') ?? '';
    expect((await attacker.get(`/auth/providers/callback?${query}`)).headers.location).toMatch(
      /3000\/$/,
    );
    attacker.cookies.set('lm_flow', flow);
    const second = await attacker.get(`/auth/providers/callback?${query}`);
    expect(second.headers.location).toContain('error=invalid_flow');
  });

  it('refuses a token made for another request', async () => {
    fake.state.wrongNonce = true;
    expect(await signIn(test.client(), { sub: 'u1', name: 'x' })).toBe(
      '/login?error=provider_failed',
    );
    fake.state.wrongNonce = false;
  });

  it('links an account, then signs in with it, still asking for two-factor', async () => {
    const { client } = await createUser(test, 'linker', ['monitoring']);
    const person = { sub: 'u9', name: 'Linker' };
    expect(await signIn(client, person, 'link')).toBe('/account?linked=1');
    expect((await client.get('/account/identities')).body).toMatchObject([
      { providerName: 'Zitadel', label: 'Linker' },
    ]);
    const { client: thief } = await createUser(test, 'thief', ['monitoring']);
    expect(await signIn(thief, person, 'link')).toBe('/account?error=already_linked');

    const factor = await enableTwoFactor(client);
    const next = test.client();
    const location = await signIn(next, person);
    expect(location).toMatch(/^\/login#challenge=/);
    expect((await next.get('/auth/me')).status).toBe(401);
    const challenge = location.split('=')[1];
    const code = factor.code();
    expect((await next.post('/auth/login/two-factor', { challenge, code })).status).toBe(204);
    expect((await next.get('/auth/me')).body.username).toBe('linker');
  });

  it('cannot link with a stale session or without one', async () => {
    const { client, id } = await createUser(test, 'stale-linker', ['read-only']);
    await test.context.db
      .updateTable('sessions')
      .set({ authenticated_at: 0 })
      .where('user_id', '=', id)
      .execute();
    expect((await start(client, 'link')).body.error.code).toBe('reauthentication_required');
    expect((await start(test.client(), 'link')).status).toBe(401);
  });

  it('supports Discord', async () => {
    const created = await owner.post('/sign-in-providers', {
      ...details,
      kind: 'discord',
      name: 'Discord',
      issuer: null,
      allowSignup: true,
    });
    expect(created.status, created.text).toBe(201);
    const client = test.client();
    const person = { sub: '123456789012345678', name: 'unused' };
    expect(await signIn(client, person, 'login', created.body.id as string)).toBe('/');
    expect((await client.get('/auth/me')).body.username).toBe('discord.person');
  });

  it('protects its settings', async () => {
    const base = { ...details, kind: 'oidc', name: 'Bad' };
    const attempt = async (change: object) =>
      (await owner.post('/sign-in-providers', { ...base, issuer: 'https://x.example', ...change }))
        .body.error.code as string;
    expect(await attempt({ issuer: 'http://idp.example.com' })).toBe('insecure_issuer');
    expect(await attempt({ defaultRoleId: 'owner' })).toBe('invalid_default_role');
    expect(await attempt({ issuer: null })).toBe('validation_failed');

    const changed = await owner.patch(`/sign-in-providers/${oidcId}`, {
      issuer: 'https://other.example',
    });
    expect(changed.body.error.code).toBe('issuer_in_use');
    const secrets = (await owner.get('/secrets')).body as { id: string; usedBy: string[] }[];
    const used = secrets.find((secret) => secret.usedBy.includes('sign-in: Zitadel'));
    const revoke = await owner.post(`/secrets/${used?.id ?? ''}/revoke`);
    expect(revoke.body.error.code).toBe('secret_in_use');
  });

  it('deletes a provider together with its secret', async () => {
    const before = ((await owner.get('/secrets')).body as unknown[]).length;
    expect((await owner.delete(`/sign-in-providers/${oidcId}`)).status).toBe(204);
    expect((await owner.get('/secrets')).body).toHaveLength(before - 1);
    expect((await start(test.client())).status).toBe(404);
  });
});
