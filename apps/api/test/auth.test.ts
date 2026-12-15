import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  bareTestApp,
  createTestApp,
  createUser,
  databaseKinds,
  enableTwoFactor,
  PASSWORD,
  type TestApp,
} from './helpers.js';

describe.each(databaseKinds)('accounts on %s', (kind) => {
  let test: TestApp;
  beforeAll(async () => {
    test = await createTestApp(kind);
  });
  afterAll(() => test.app.close());

  it('needs the setup code, and can be set up once', async () => {
    const fresh = await bareTestApp(kind);
    const details = { username: 'ada', displayName: 'Ada', password: PASSWORD };
    const guest = fresh.client();
    expect((await guest.get('/setup')).body).toEqual({ required: true });
    const wrong = await guest.post('/setup', { ...details, code: 'AAAAA-AAAAA' });
    expect(wrong.body.error.code).toBe('invalid_setup_code');

    // Two people racing for the first account: only one can win.
    const attempts = await Promise.all([
      fresh.client().post('/setup', { ...details, code: fresh.setupCode }),
      fresh.client().post('/setup', { ...details, username: 'eve', code: fresh.setupCode }),
    ]);
    expect(attempts.filter((a) => a.status === 204)).toHaveLength(1);
    expect((await guest.get('/setup')).body).toEqual({ required: false });
    expect(await fresh.context.db.selectFrom('users').select('id').execute()).toHaveLength(1);
    await fresh.app.close();
  });

  it('signs in and out', async () => {
    const client = test.client();
    expect((await client.get('/auth/me')).status).toBe(401);
    expect((await client.login('Ada')).body).toEqual({ status: 'signed-in' });
    const me = await client.get('/auth/me');
    expect(me.body).toMatchObject({ username: 'ada', hasPassword: true, twoFactorEnabled: false });
    expect(me.body.permissions).toContain('owners.manage');

    const token = client.cookies.get('lm_session') ?? '';
    expect((await client.post('/auth/logout')).status).toBe(204);
    expect(client.cookies.has('lm_session')).toBe(false);
    client.cookies.set('lm_session', token);
    expect((await client.get('/auth/me')).status).toBe(401);
  });

  it('gives the same answer for unknown users and wrong passwords', async () => {
    const client = test.client();
    const unknown = (await client.login('nobody-here', 'wrong password')).body.error;
    const wrong = (await client.login('ada', 'wrong password')).body.error;
    expect([unknown.code, unknown.message]).toEqual([wrong.code, wrong.message]);
    expect(unknown.code).toBe('invalid_credentials');
  });

  it('refuses changes from other sites', async () => {
    const client = await test.signedIn('ada');
    for (const headers of [{ origin: 'https://evil.example' }, { origin: 'null' }, {}]) {
      client.headers = headers;
      expect((await client.post('/auth/logout')).body.error.code).toBe('invalid_origin');
      expect((await client.login('ada')).status).toBe(403);
    }
    expect((await client.get('/auth/me')).status).toBe(200);
  });

  it('sets safe cookie attributes', async () => {
    const cookie = String((await test.client().login('ada')).headers['set-cookie']);
    for (const part of ['HttpOnly', 'SameSite=Lax', 'Path=/']) expect(cookie).toContain(part);
  });

  it('stores only hashes of passwords and sessions', async () => {
    const client = await test.signedIn('ada');
    const sessions = await test.context.db.selectFrom('sessions').selectAll().execute();
    const users = await test.context.db.selectFrom('users').selectAll().execute();
    expect(JSON.stringify(sessions)).not.toContain(client.cookies.get('lm_session'));
    expect(JSON.stringify(users)).not.toContain(PASSWORD);
  });

  it('blocks repeated guesses for one address and user', async () => {
    await createUser(test, 'guessed', ['read-only']);
    const attacker = test.client();
    for (let i = 0; i < 5; i += 1) await attacker.login('guessed', 'wrong password');
    expect((await attacker.login('guessed')).status).toBe(429);
    expect((await attacker.login('ada')).status).toBe(200);
  });

  it('ends other sessions when the password changes', async () => {
    const { client } = await createUser(test, 'changer', ['read-only']);
    const other = await test.signedIn('changer');
    const body = { currentPassword: 'nope', newPassword: 'another long password' };
    expect((await client.post('/account/password', body)).status).toBe(403);
    body.currentPassword = PASSWORD;
    expect((await client.post('/account/password', body)).status).toBe(204);
    expect((await client.get('/auth/me')).status).toBe(200);
    expect((await other.get('/auth/me')).status).toBe(401);
    expect((await other.login('changer', 'another long password')).status).toBe(200);
  });

  it('expires sessions', async () => {
    const { client, id } = await createUser(test, 'sleeper', ['read-only']);
    await test.context.db
      .updateTable('sessions')
      .set({ expires_at: Date.now() - 1 })
      .where('user_id', '=', id)
      .execute();
    expect((await client.get('/auth/me')).status).toBe(401);
  });

  it('lists sessions and ends one', async () => {
    const { client } = await createUser(test, 'sessions', ['read-only']);
    const other = await test.signedIn('sessions');
    const list = (await client.get('/account/sessions')).body as { id: string; current: boolean }[];
    expect(list).toHaveLength(2);
    const path = `/account/sessions/${list.find((s) => !s.current)?.id ?? ''}`;
    // Another user cannot end it, or learn that it exists.
    expect((await (await test.signedIn('ada')).delete(path)).status).toBe(404);
    expect((await client.delete(path)).status).toBe(204);
    expect((await other.get('/auth/me')).status).toBe(401);
  });

  it('asks for the password again before dangerous actions', async () => {
    const { client, id } = await createUser(test, 'stale', ['administrator']);
    await test.context.db
      .updateTable('sessions')
      .set({ authenticated_at: 0 })
      .where('user_id', '=', id)
      .execute();
    const create = () => client.post('/secrets', { name: 'x', value: 'some value' });
    expect((await create()).body.error.code).toBe('reauthentication_required');
    expect((await client.post('/auth/reauthenticate', { password: 'nope' })).status).toBe(403);
    expect((await client.post('/auth/reauthenticate', { password: PASSWORD })).status).toBe(204);
    expect((await create()).status).toBe(201);
  });

  it('requires a two-factor code, once', async () => {
    const { client } = await createUser(test, 'careful', ['administrator']);
    const factor = await enableTwoFactor(client);
    const me = await client.get('/auth/me');
    expect(me.body).toMatchObject({ twoFactorEnabled: true, recoveryCodesLeft: 10 });

    const next = test.client();
    const submit = (challenge: string, code: string) =>
      next.post('/auth/login/two-factor', { challenge, code });
    const login = await next.login('careful');
    expect(login.body.status).toBe('two-factor-required');
    expect((await next.get('/auth/me')).status).toBe(401);
    const challenge = login.body.challenge as string;
    const code = factor.code();
    expect((await submit(challenge, '000000')).body.error.code).toBe('invalid_code');
    expect((await submit(challenge, code)).status).toBe(204);
    expect((await next.get('/auth/me')).status).toBe(200);

    // Neither the challenge nor the code works again.
    expect((await submit(challenge, code)).body.error.code).toBe('challenge_expired');
    const again = (await next.login('careful')).body.challenge as string;
    expect((await submit(again, code)).body.error.code).toBe('invalid_code');
  });

  it('accepts each recovery code once', async () => {
    const { client } = await createUser(test, 'forgetful', ['read-only']);
    const { recoveryCodes } = await enableTwoFactor(client);
    const code = recoveryCodes[0]?.toLowerCase();
    const attempt = async () => {
      const next = test.client();
      const { challenge } = (await next.login('forgetful')).body;
      return (await next.post('/auth/login/two-factor', { challenge, code })).status;
    };
    expect(await attempt()).toBe(204);
    expect(await attempt()).toBe(401);
    expect((await client.get('/auth/me')).body.recoveryCodesLeft).toBe(9);
  });

  it('limits two-factor guesses, also when they arrive together', async () => {
    const { client } = await createUser(test, 'bruteforced', ['read-only']);
    await enableTwoFactor(client);
    const next = test.client();
    const { challenge } = (await next.login('bruteforced')).body;
    const guesses = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        next.post('/auth/login/two-factor', { challenge, code: String(100_000 + i) }),
      ),
    );
    const checked = guesses.filter((g) => g.body.error.code === 'invalid_code');
    expect(checked.length).toBeLessThanOrEqual(5);
    expect((await next.login('bruteforced')).status).toBe(429);
  });

  it('needs the two-factor code as well when confirming the password', async () => {
    const { client } = await createUser(test, 'confirming', ['read-only']);
    const factor = await enableTwoFactor(client);
    const only = await client.post('/auth/reauthenticate', { password: PASSWORD });
    expect(only.body.error.code).toBe('code_required');
    const both = { password: PASSWORD, code: factor.code() };
    expect((await client.post('/auth/reauthenticate', both)).status).toBe(204);
  });

  it('deletes the two-factor secret when it is turned off', async () => {
    const { client, id } = await createUser(test, 'leaver', ['read-only']);
    const secrets = () =>
      test.context.db.selectFrom('secrets').select('id').where('name', 'like', `%${id}`).execute();
    await enableTwoFactor(client);
    expect(await secrets()).toHaveLength(1);
    expect((await client.delete('/account/two-factor')).status).toBe(204);
    expect((await test.client().login('leaver')).body.status).toBe('signed-in');
    expect(await secrets()).toEqual([]);
  });
});
