import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateMasterKey } from '@lavalink-manager/crypto';
import { openDatabase } from '@lavalink-manager/db';
import type { AuditEntry, ServerMessage } from '@lavalink-manager/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { loadConfig, loadMasterKeys } from '../src/config.js';
import {
  type Client,
  createTestApp,
  createUser,
  databaseKinds,
  ORIGIN,
  PASSWORD,
  type TestApp,
  waitFor,
} from './helpers.js';

describe.each(databaseKinds)('platform on %s', (kind) => {
  let test: TestApp;
  let owner: Client;
  beforeAll(async () => {
    test = await createTestApp(kind);
    owner = await test.signedIn('ada');
  });
  afterAll(() => test.app.close());

  it('answers errors in one shape, without internal details', async () => {
    const invalid = await owner.post('/users', { username: '!', password: 'short' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('validation_failed');
    const paths = (invalid.body.error.details as { path: string }[]).map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['username', 'password', 'roleIds']));
    expect(invalid.body.error.requestId).toBe(invalid.headers['x-request-id']);

    expect((await owner.get('/nothing-here')).body.error.code).toBe('not_found');
    expect((await owner.get('/jobs?limit=9999')).status).toBe(400);
    expect((await owner.get('/health')).body).toEqual({ status: 'ok' });
  });

  it('sends security headers', async () => {
    const { headers } = await test.client().get('/health');
    expect(headers['content-security-policy']).toContain("default-src 'none'");
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['cache-control']).toBe('no-store');
  });

  it('describes itself with OpenAPI', async () => {
    const document = (await owner.get('/api/docs/json')).body;
    expect(document.openapi).toBe('3.1.0');
    const create = document.paths['/api/v1/users'].post;
    expect(create.description).toContain('users.manage');
    expect(create.requestBody.content['application/json'].schema.properties).toHaveProperty(
      'username',
    );
    expect((await owner.get('/api/docs/')).text).toContain('swagger');
  });

  it('never reveals a secret after it is stored', async () => {
    const value = 'SuperSecretValue-1234567890';
    const created = await owner.post('/secrets', { name: 'Webhook', value });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Webhook', hint: '••••7890', revokedAt: null });
    const id = created.body.id as string;
    expect(await test.context.secrets.read(id)).toBe(value);

    const rows = await test.context.db.selectFrom('secrets').selectAll().execute();
    const seen = [
      created.text,
      (await owner.get('/secrets')).text,
      (await owner.get('/audit')).text,
      JSON.stringify(rows),
      test.logs.join('\n'),
    ];
    for (const text of seen) expect(text).not.toContain(value);
    test.context.logger.error({ note: value }, `Failed with ${value}`);
    expect(test.logs.at(-1)).not.toContain(value);

    const replaced = await owner.put(`/secrets/${id}`, { value: 'another-secret-value-42' });
    expect(replaced.status).toBe(200);
    expect(await test.context.secrets.read(id)).toBe('another-secret-value-42');
    const revoked = await owner.post(`/secrets/${id}/revoke`);
    expect(revoked.body.revokedAt).toBeGreaterThan(0);
    await expect(test.context.secrets.read(id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps passwords out of the log', () => {
    expect(test.logs.length).toBeGreaterThan(5);
    expect(test.logs.join('\n')).not.toContain(PASSWORD);
  });

  it('repeats the answer for the same idempotency key', async () => {
    const send = (key: string, name: string) => {
      const client = test.client();
      for (const [cookie, value] of owner.cookies) client.cookies.set(cookie, value);
      client.headers = { origin: ORIGIN, 'idempotency-key': key };
      return client.post('/roles', { name, permissions: ['jobs.read'] });
    };
    const first = await send('key-1', 'Once');
    const second = await send('key-1', 'Once');
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect((await send('key-1', 'Different')).status).toBe(422);

    const parallel = await Promise.all([1, 2, 3, 4].map(() => send('key-2', 'Parallel')));
    const roles = (await owner.get('/roles')).body as { name: string }[];
    expect(roles.filter((role) => role.name === 'Parallel')).toHaveLength(1);
    expect(parallel.every((r) => [201, 409].includes(r.status))).toBe(true);

    // A failed request does not use up the key.
    expect((await send('key-3', 'Once')).status).toBe(409);
    expect((await send('key-3', 'Fixed')).status).toBe(201);
  });

  it('records, filters and pages the audit log', async () => {
    const all: AuditEntry[] = [];
    let cursor = '';
    do {
      const page = (await owner.get(`/audit?limit=3${cursor}`)).body as {
        items: AuditEntry[];
        nextCursor: string | null;
      };
      all.push(...page.items);
      cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : '';
    } while (cursor);
    expect(new Set(all.map((entry) => entry.id)).size).toBe(all.length);
    expect(all.at(-1)).toMatchObject({ action: 'setup.completed', targetName: 'ada' });

    const secrets = (await owner.get('/audit?action=secret.')).body.items as AuditEntry[];
    expect(secrets.map((e) => e.action)).toEqual([
      'secret.revoked',
      'secret.replaced',
      'secret.created',
    ]);
    const search = (await owner.get('/audit?search=WEBHOOK')).body.items as AuditEntry[];
    expect(search).toHaveLength(3);
    // `%` is ordinary text, not a pattern.
    expect((await owner.get('/audit?search=%25')).body.items).toEqual([]);
    await test.client().login('ada', 'wrong');
    const failed = (await owner.get('/audit?result=failure')).body.items as AuditEntry[];
    expect(failed[0]).toMatchObject({ action: 'auth.sign-in-failed', actorType: 'anonymous' });
  });

  it('exports the audit log without spreadsheet formulas', async () => {
    await owner.post('/secrets', { name: '=HYPERLINK("http://evil")', value: 'some value' });
    const csv = await owner.get('/audit/export?format=csv');
    expect(csv.headers['content-disposition']).toMatch(/audit-.*\.csv/);
    expect(csv.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csv.text).not.toContain(',"=HYPERLINK');
    const json = await owner.get('/audit/export?format=json');
    expect((JSON.parse(json.text) as AuditEntry[]).length).toBeGreaterThan(5);
  });

  it('records a change of name', async () => {
    expect((await owner.patch('/account', { displayName: 'Ada L.' })).status).toBe(204);
    expect((await owner.get('/auth/me')).body.displayName).toBe('Ada L.');
    const { items } = (await owner.get('/audit?action=account.')).body as { items: AuditEntry[] };
    expect(items[0]).toMatchObject({ action: 'account.profile-changed', actorName: 'ada' });
  });

  it('changes retention', async () => {
    expect((await owner.get('/settings/retention')).body).toEqual({ auditDays: 365, jobDays: 30 });
    const next = { auditDays: 90, jobDays: 7 };
    expect((await owner.put('/settings/retention', next)).status).toBe(200);
    expect((await owner.get('/settings/retention')).body).toEqual(next);
    expect((await owner.put('/settings/retention', { ...next, jobDays: 0 })).status).toBe(400);
  });
});

describe('live updates', () => {
  let test: TestApp;
  let url: string;
  beforeAll(async () => {
    test = await createTestApp();
    await test.app.listen({ port: 0, host: '127.0.0.1' });
    url = `ws://127.0.0.1:${(test.app.server.address() as AddressInfo).port}/api/v1/ws`;
    test.context.jobs.start();
  });
  afterAll(() => test.app.close());

  const connect = (client: Client, origin = ORIGIN) => {
    const cookie = `lm_session=${client.cookies.get('lm_session') ?? ''}`;
    const socket = new WebSocket(url, { headers: { cookie, origin } });
    const messages: ServerMessage[] = [];
    let closed: number | null = null;
    socket.on('message', (data: Buffer) =>
      messages.push(JSON.parse(data.toString()) as ServerMessage),
    );
    socket.on('close', (code) => (closed = code));
    socket.on('error', () => undefined);
    return { socket, messages, closed: () => closed };
  };
  const open = async (client: Client) => {
    const connection = connect(client);
    await waitFor(() => connection.socket.readyState === WebSocket.OPEN);
    connection.socket.send(JSON.stringify({ type: 'subscribe', channel: 'jobs' }));
    await waitFor(() => connection.messages.length > 0);
    return connection;
  };

  it('refuses other sites and people who are not signed in', async () => {
    const owner = await test.signedIn('ada');
    for (const connection of [connect(test.client()), connect(owner, 'https://evil.example')]) {
      await waitFor(() => connection.closed() !== null);
      expect(connection.closed()).toBe(1006);
    }
  });

  it('follows a job to the end', async () => {
    const owner = await test.signedIn('ada');
    const { socket, messages } = await open(owner);
    expect(messages[0]).toEqual({ type: 'subscribed', channel: 'jobs' });
    const started = await owner.post('/jobs', { type: 'system.prune' });
    expect(started.status).toBe(202);
    await waitFor(() =>
      messages.some(
        (m) =>
          m.type === 'event' &&
          m.channel === 'jobs' &&
          m.data.id === started.body.id &&
          m.data.state === 'succeeded',
      ),
    );
    socket.send('not json');
    await waitFor(() => messages.at(-1)?.type === 'error');
    socket.close();
  });

  it('checks permission for each channel', async () => {
    const { client } = await createUser(test, 'watcher', ['read-only']);
    const { socket, messages } = await open(client);
    expect(messages[0]).toMatchObject({ type: 'error', code: 'forbidden' });
    socket.close();
  });

  it('ends when access ends', async () => {
    const { client, id } = await createUser(test, 'former', ['monitoring']);
    const connection = await open(client);
    const owner = await test.signedIn('ada');
    await owner.patch(`/users/${id}`, { roleIds: ['read-only'] });
    await waitFor(() => connection.messages.at(-1)?.type === 'unsubscribed');
    await owner.patch(`/users/${id}`, { disabled: true });
    await waitFor(() => connection.closed() === 4401);
  });
});

describe('master keys', () => {
  it('are created once, then reused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-key-'));
    try {
      const config = loadConfig({ LM_MASTER_KEY_FILE: join(dir, 'keys', 'master.key') });
      const first = loadMasterKeys(config);
      expect(first.generated).toBe(true);
      expect(loadMasterKeys(config)).toEqual({ keys: first.keys, generated: false });
      expect(readFileSync(config.masterKeyFile, 'utf8').trim()).toBe(first.keys[0]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('can be replaced without losing secrets, and stop a start with the wrong one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-rotate-'));
    const path = join(dir, 'manager.db');
    const [oldKey, newKey] = [generateMasterKey(), generateMasterKey()];
    const restart = async (masterKeys: string[]) =>
      createTestAppFrom(await openDatabase(path), masterKeys);
    try {
      const first = await createTestApp('sqlite', {
        database: await openDatabase(path),
        masterKeys: [oldKey],
      });
      const secret = await (
        await first.signedIn('ada')
      ).post('/secrets', { name: 'kept', value: 'value to keep' });
      await first.app.close();

      await expect(restart([newKey])).rejects.toThrow(/need master key/);

      const both = await restart([newKey, oldKey]);
      const owner = await both.signedIn('ada');
      expect((await owner.get('/system')).body.encryption.secretsOnOldKeys).toBe(1);
      expect((await owner.post('/secrets/rewrap')).body).toEqual({ moved: 1 });
      await both.app.close();

      const last = await restart([newKey]);
      expect(await last.context.secrets.read(secret.body.id as string)).toBe('value to keep');
      await last.app.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

async function createTestAppFrom(
  database: Awaited<ReturnType<typeof openDatabase>>,
  masterKeys: string[],
) {
  const { bareTestApp } = await import('./helpers.js');
  try {
    return await bareTestApp('sqlite', { database, masterKeys });
  } catch (error) {
    await database.db.destroy();
    throw error;
  }
}
