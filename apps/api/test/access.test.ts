import { builtInRoles, isAllowed } from '@lavalink-manager/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestApp, createUser, databaseKinds, PASSWORD, type TestApp } from './helpers.js';

describe('scoped grants', () => {
  it('limits a grant to its host or instance', () => {
    const grants = [
      { permission: 'instances.operate', scope: 'host', scopeId: 'h1' },
      { permission: 'instances.operate', scope: 'instance', scopeId: 'i9' },
    ] as const;
    const allowed = (resource?: object) => isAllowed(grants, 'instances.operate', resource);
    expect(allowed({ hostId: 'h1', instanceId: 'i1' })).toBe(true);
    expect(allowed({ hostId: 'h2', instanceId: 'i9' })).toBe(true);
    expect(allowed({ hostId: 'h2', instanceId: 'i1' })).toBe(false);
    expect(allowed()).toBe(false);
    expect(isAllowed(grants, 'instances.manage', { hostId: 'h1' })).toBe(false);
  });

  it('keeps encryption and owners away from administrators', () => {
    const administrator = builtInRoles.find((role) => role.id === 'administrator');
    expect(administrator?.permissions).not.toContain('owners.manage');
    expect(administrator?.permissions).not.toContain('encryption.manage');
  });
});

describe.each(databaseKinds)('permissions on %s', (kind) => {
  let test: TestApp;
  beforeAll(async () => {
    test = await createTestApp(kind);
  });
  afterAll(() => test.app.close());

  const bot = (token: string) => {
    const client = test.client();
    client.headers = { authorization: `Bearer ${token}` };
    return client;
  };

  it('refuses every protected endpoint without signing in', async () => {
    const owner = await test.signedIn('ada');
    const { paths } = (await owner.get('/api/docs/json')).body as {
      paths: Record<string, Record<string, { security: unknown[] }>>;
    };
    const guest = test.client();
    const open: string[] = [];
    let closed = 0;
    for (const [path, methods] of Object.entries(paths)) {
      for (const [method, { security }] of Object.entries(methods)) {
        if (security.length === 0) {
          open.push(`${method} ${path}`);
          continue;
        }
        closed += 1;
        const url = path.replace(/\{\w+\}/g, 'x');
        const response = await guest.send(method.toUpperCase() as 'GET', url);
        expect(response.status, `${method} ${path}`).toBe(401);
      }
    }
    expect(closed).toBeGreaterThan(35);
    // A new public endpoint must be added here on purpose.
    expect(open.sort()).toEqual([
      'get /api/v1/auth/providers',
      'get /api/v1/auth/providers/callback',
      'get /api/v1/health',
      'get /api/v1/setup',
      'post /api/v1/auth/login',
      'post /api/v1/auth/login/two-factor',
      'post /api/v1/auth/providers/{id}/start',
      'post /api/v1/setup',
    ]);
    expect((await guest.get('/api/docs/')).status).toBe(401);
  });

  it('limits what a read-only user can do', async () => {
    const { client } = await createUser(test, 'reader', ['read-only']);
    expect((await client.get('/system')).status).toBe(200);
    for (const path of ['/users', '/roles', '/audit', '/audit/export?format=csv', '/secrets']) {
      expect((await client.get(path)).status, path).toBe(403);
    }
    const retention = await client.put('/settings/retention', { auditDays: 1, jobDays: 1 });
    expect(retention.status).toBe(403);
    expect((await client.post('/jobs', { type: 'system.prune' })).status).toBe(403);
  });

  it('stops administrators from gaining more than they have', async () => {
    const ownerId = (await (await test.signedIn('ada')).get('/auth/me')).body.id as string;
    const { client: admin, id } = await createUser(test, 'admin', ['administrator']);
    const account = { displayName: 'x', password: PASSWORD };
    const attempts = [
      await admin.post('/users', { ...account, username: 'evil', roleIds: ['owner'] }),
      await admin.patch(`/users/${ownerId}`, { disabled: true }),
      await admin.patch(`/users/${ownerId}`, { displayName: 'hacked' }),
      await admin.post(`/users/${ownerId}/password`, { password: 'a new long password' }),
      await admin.delete(`/users/${ownerId}/two-factor`),
      await admin.delete(`/users/${ownerId}`),
      await admin.post('/roles', { name: 'Evil', permissions: ['owners.manage'] }),
      await admin.post('/secrets/rewrap'),
    ];
    expect(attempts.map((a) => a.status)).toEqual(attempts.map(() => 403));
    const self = await admin.patch(`/users/${id}`, { roleIds: ['owner'] });
    expect(self.body.error.code).toBe('own_account');
    const helper = { ...account, username: 'helper', roleIds: ['read-only'] };
    expect((await admin.post('/users', helper)).status).toBe(201);
  });

  it('stops an administrator from editing a stronger custom role', async () => {
    const owner = await test.signedIn('ada');
    const role = await owner.post('/roles', {
      name: 'Key keeper',
      permissions: ['encryption.manage'],
    });
    const path = `/roles/${role.body.id as string}`;
    const { client } = await createUser(test, 'admin2', ['administrator']);
    const change = { name: 'Key keeper', permissions: ['users.read'] };
    expect((await client.put(path, change)).status).toBe(403);
    expect((await client.delete(path)).status).toBe(403);
  });

  it('always keeps an active owner', async () => {
    const owner = await test.signedIn('ada');
    const ownerId = (await owner.get('/auth/me')).body.id as string;
    const second = await createUser(test, 'owner2', ['owner']);
    // Both owners disable each other at the same time.
    await Promise.all([
      owner.patch(`/users/${second.id}`, { disabled: true }),
      second.client.patch(`/users/${ownerId}`, { disabled: true }),
    ]);
    const { db } = test.context;
    const active = await db
      .selectFrom('users')
      .select('username')
      .where('disabled', '=', 0)
      .where('username', 'in', ['ada', 'owner2'])
      .execute();
    expect(active).toHaveLength(1);
    await db.updateTable('users').set({ disabled: 0 }).where('username', '=', 'ada').execute();
  });

  it('applies custom roles at once, and protects those in use', async () => {
    const owner = await test.signedIn('ada');
    const role = await owner.post('/roles', { name: 'Auditor', permissions: ['audit.read'] });
    const path = `/roles/${role.body.id as string}`;
    const duplicate = await owner.post('/roles', { name: 'auditor', permissions: ['audit.read'] });
    expect(duplicate.body.error.code).toBe('role_name_taken');

    const { client } = await createUser(test, 'auditor', [role.body.id as string]);
    expect((await client.get('/audit')).status).toBe(200);
    expect((await client.get('/users')).status).toBe(403);
    expect((await owner.delete(path)).body.error.code).toBe('role_in_use');

    const update = { name: 'Auditor', permissions: ['users.read'] };
    expect((await owner.put(path, update)).status).toBe(200);
    expect((await client.get('/audit')).status).toBe(403);
    expect((await client.get('/users')).status).toBe(200);
    expect((await owner.put('/roles/owner', update)).body.error.code).toBe('built_in_role');
  });

  it('signs out users who are disabled', async () => {
    const { client, id } = await createUser(test, 'leaving', ['read-only']);
    await (await test.signedIn('ada')).patch(`/users/${id}`, { disabled: true });
    expect((await client.get('/auth/me')).status).toBe(401);
    expect((await client.login('leaving')).body.error.code).toBe('invalid_credentials');
  });

  it('gives API keys only their own permissions', async () => {
    const owner = await test.signedIn('ada');
    const created = await owner.post('/api-keys', {
      name: 'bot',
      permissions: ['system.read'],
      expiresInDays: 30,
    });
    expect(created.status).toBe(201);
    const { token, key } = created.body as { token: string; key: { id: string } };
    const client = bot(token);
    expect((await client.get('/system')).status).toBe(200);
    expect((await client.get('/users')).status).toBe(403);
    expect((await client.post('/api-keys', {})).body.error.code).toBe('session_required');

    const { db } = test.context;
    expect((await owner.get('/api-keys')).text).not.toContain(token);
    const stored = await db.selectFrom('api_keys').selectAll().execute();
    expect(JSON.stringify(stored)).not.toContain(token);
    await db
      .updateTable('api_keys')
      .set({ expires_at: Date.now() - 1 })
      .where('id', '=', key.id)
      .execute();
    expect((await client.get('/system')).status).toBe(401);
  });

  it('never lets an API key exceed its owner', async () => {
    const { client, id } = await createUser(test, 'keyholder', ['monitoring']);
    const make = (permissions: string[]) =>
      client.post('/api-keys', { name: 'k', permissions, expiresInDays: null });
    expect((await make(['audit.read'])).status).toBe(403);
    expect((await make(['users.manage'])).body.error.code).toBe('permission_needs_session');
    const key = bot((await make(['jobs.read'])).body.token as string);
    expect((await key.get('/jobs')).status).toBe(200);
    await (await test.signedIn('ada')).patch(`/users/${id}`, { roleIds: ['read-only'] });
    expect((await key.get('/jobs')).status).toBe(403);
  });

  it('keeps API keys private to their owner', async () => {
    const { client: one } = await createUser(test, 'one', ['monitoring']);
    const { client: two } = await createUser(test, 'two', ['monitoring']);
    const body = { name: 'mine', permissions: ['jobs.read'], expiresInDays: null };
    const { token, key } = (await one.post('/api-keys', body)).body as {
      token: string;
      key: { id: string };
    };
    expect((await two.get('/api-keys')).body).toEqual([]);
    expect((await two.delete(`/api-keys/${key.id}`)).status).toBe(404);
    expect((await one.delete(`/api-keys/${key.id}`)).status).toBe(204);
    expect((await bot(token).get('/jobs')).status).toBe(401);
  });
});
