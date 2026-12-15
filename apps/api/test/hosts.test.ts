import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type AgentKey,
  createLogger,
  generateAgentKey,
  Redactor,
  signProof,
} from '@lavalink-manager/crypto';
import { agentProof } from '@lavalink-manager/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { runAgent } from '../../agent/src/agent.js';
import { digestOf, FakeDocker } from '../../agent/test/fake-docker.js';
import type { AgentError } from '../src/services/agents.js';
import {
  type Client,
  createTestApp,
  createUser,
  databaseKinds,
  type TestApp,
  waitFor,
} from './helpers.js';

describe.each(databaseKinds)('Docker hosts on %s', (kind) => {
  let test: TestApp;
  let owner: Client;
  let engine: FakeDocker;
  let url: string;
  const cleanUps: (() => Promise<unknown>)[] = [];

  beforeAll(async () => {
    test = await createTestApp(kind, { agentTimings: { heartbeatMs: 200, silenceMs: 2500 } });
    owner = await test.signedIn('ada');
    url = await test.app.listen({ host: '127.0.0.1', port: 0 });
    (test.context.config.agentUrls as string[]).push(url);
    engine = await new FakeDocker().start();
  });
  afterEach(async () => {
    for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
  });
  afterAll(async () => {
    await test.app.close();
    await engine.stop();
  });

  let counter = 0;
  const addHost = async () => {
    const created = await owner.post('/hosts', { name: `host-${(counter += 1)}` });
    expect(created.status).toBe(201);
    return { id: created.body.host.id as string, token: created.body.enrolment.token as string };
  };
  const stateOf = async (id: string) =>
    (await owner.get(`/hosts/${id}`)).body.state as string | undefined;
  const reaches = (id: string, state: string) => waitFor(async () => (await stateOf(id)) === state);

  /** Runs the real agent in this process. */
  const startAgent = async (token: string, folder?: string) => {
    const dataFolder = folder ?? (await mkdtemp(join(tmpdir(), 'lm-agent-')));
    const stopping = new AbortController();
    const logs: string[] = [];
    const running = runAgent(
      {
        managerUrl: url,
        token,
        tokenFile: undefined,
        dataFolder,
        dockerSocket: engine.socketPath,
        privateOnly: true,
        logLevel: 'info',
      },
      createLogger('info', new Redactor(), { write: (line) => void logs.push(line) }),
      stopping.signal,
      { retryMs: 20, maxRetryMs: 100, refusedMs: 50, tokenMs: 20 },
    );
    const stop = async () => {
      stopping.abort();
      await running;
    };
    cleanUps.push(async () => {
      await stop();
      await rm(dataFolder, { recursive: true, force: true });
    });
    return { stop, logs, dataFolder };
  };

  const enrol = (token: string, key = generateAgentKey()) =>
    test.app.inject({
      method: 'POST',
      url: '/agent/v1/enrol',
      payload: { token, publicKey: key.publicKey, agentVersion: '0.0.0' },
    });

  /** Connects by hand, to do what a real agent would not. Resolves with the close code. */
  const connectByHand = (
    agentId: string,
    key: AgentKey,
    more: { managerUrl?: string; protocols?: number[]; signed?: string; silent?: boolean } = {},
  ) => {
    const socket = new WebSocket(`${url.replace('http', 'ws')}/agent/v1/connect`, {
      autoPong: more.silent !== true,
    });
    cleanUps.push(() => {
      socket.terminate();
      return Promise.resolve();
    });
    const welcomed = new Promise<void>((resolve) => {
      socket.on('message', (raw: Buffer) => {
        const message = JSON.parse(raw.toString()) as { type: string; payload: { nonce: string } };
        if (message.type === 'welcome') resolve();
        if (message.type !== 'challenge') return;
        const managerUrl = more.managerUrl ?? url;
        const proof = agentProof(more.signed ?? managerUrl, agentId, message.payload.nonce);
        socket.send(
          JSON.stringify({
            v: 1,
            type: 'authenticate',
            payload: {
              agentId,
              managerUrl,
              signature: signProof(key.privateKey, proof),
              protocols: more.protocols ?? [1],
              agentVersion: '0.0.0',
            },
          }),
        );
      });
    });
    const closed = new Promise<number>((resolve) => {
      socket.on('close', resolve);
    });
    return { socket, welcomed, closed };
  };

  it('connects a host, and shows what its agent reports', async () => {
    const { id, token } = await addHost();
    expect(await stateOf(id)).toBe('waiting');
    expect((await owner.get(`/hosts/${id}/resources`)).body.error.code).toBe('host_offline');
    const { stop, logs } = await startAgent(token);
    await reaches(id, 'online');
    await waitFor(async () => (await owner.get(`/hosts/${id}`)).body.report !== null);

    const host = (await owner.get(`/hosts/${id}`)).body;
    expect(host.report).toMatchObject({ hostname: 'fake-host', docker: { state: 'ready' } });
    expect(host.agent).toMatchObject({ remoteAddress: '127.0.0.1', revokedAt: null });
    expect(host.agent.fingerprint).toMatch(/^([0-9a-f]{4} ){3}[0-9a-f]{4}$/);

    engine.addContainer('somebody-else');
    const refreshed = await owner.post(`/hosts/${id}/refresh`);
    expect(refreshed.body.report.docker.totalContainers).toBe(1);
    const resources = await owner.get(`/hosts/${id}/resources`);
    expect(resources.body.containers).toMatchObject([{ name: 'somebody-else', managed: false }]);

    await stop();
    await reaches(id, 'offline');
    // The last report stays, with its time.
    const offline = (await owner.get(`/hosts/${id}`)).body;
    expect(offline.report.hostname).toBe('fake-host');
    expect(offline.reportedAt).toBeGreaterThan(0);
    expect(offline.agent.lastSeenAt).toBeGreaterThan(0);
    expect(`${test.logs.join('')}${logs.join('')}`).not.toContain(token);
    const audit = await owner.get('/audit?action=host.');
    expect(JSON.stringify(audit.body)).not.toContain(token);
    expect(audit.body.items.map((item: { action: string }) => item.action)).toEqual(
      expect.arrayContaining(['host.created', 'host.agent-enrolled']),
    );
  });

  it('keeps running through interruptions, without doing things twice', async () => {
    const { id, token } = await addHost();
    const { dataFolder, stop } = await startAgent(token);
    await reaches(id, 'online');
    engine.holdDownloads = true;
    const progress: number[] = [];
    const input = { reference: 'ghcr.io/example/long', digest: digestOf(`long ${kind}`) };
    const options = { operationId: 'job-1', onProgress: (n: number) => void progress.push(n) };
    const pulling = test.context.agents.run(id, 'image.pull', input, options);
    await waitFor(() => progress.length > 0);

    for (const client of test.app.websocketServer.clients) client.terminate();
    await reaches(id, 'offline');
    await reaches(id, 'online');
    engine.holdDownloads = false;
    const result = await pulling;
    expect(result.architecture).toBe('amd64');
    const downloads = () =>
      engine.requests.filter((request) => request.query.tag === input.digest).length;
    expect(downloads()).toBe(1);

    // A restarted agent uses its saved identity and results, not the used token.
    await stop();
    await reaches(id, 'offline');
    await startAgent(token, dataFolder);
    await reaches(id, 'online');
    expect(await test.context.agents.run(id, 'image.pull', input, options)).toEqual(result);
    expect(downloads()).toBe(1);
  });

  it('passes on errors, timeouts and cancelling', async () => {
    const { id, token } = await addHost();
    await startAgent(token);
    await reaches(id, 'online');
    const { agents } = test.context;
    const theirs = engine.addContainer('theirs');
    const codeOf = (promise: Promise<unknown>) =>
      promise.then(
        () => 'ok',
        (error: unknown) => (error as AgentError).code,
      );
    expect(await codeOf(agents.run(id, 'container.start', { id: theirs.Id }))).toBe('not_managed');
    expect(await codeOf(agents.run(id, 'container.start', { id: 'f'.repeat(64) }))).toBe(
      'not_found',
    );

    engine.holdDownloads = true;
    const input = { reference: 'ghcr.io/example/slow', digest: digestOf(`slow ${kind}`) };
    const cancelling = new AbortController();
    const cancelled = codeOf(agents.run(id, 'image.pull', input, { signal: cancelling.signal }));
    await waitFor(() => engine.requests.some((request) => request.query.tag === input.digest));
    cancelling.abort();
    expect(await cancelled).toBe('cancelled');
    expect(await codeOf(agents.run(id, 'image.pull', input, { timeoutMs: 1000 }))).toBe('timeout');
    engine.holdDownloads = false;
  });

  it('accepts a token once, and only in time', async () => {
    const { id, token } = await addHost();
    const key = generateAgentKey();
    const first = await enrol(token, key);
    expect(first.statusCode).toBe(200);
    // The agent asks again if the answer got lost.
    const again = await enrol(token, key);
    expect(again.json()).toEqual(first.json());
    expect((await enrol(token)).statusCode).toBe(401);
    expect((await enrol('lme_wrong')).statusCode).toBe(401);

    const late = (await owner.post(`/hosts/${id}/enrolment`)).body.token as string;
    await test.context.db.updateTable('enrolment_tokens').set({ expires_at: 1 }).execute();
    expect((await enrol(late)).statusCode).toBe(401);
    const replaced = (await owner.post(`/hosts/${id}/enrolment`)).body.token as string;
    const newest = (await owner.post(`/hosts/${id}/enrolment`)).body.token as string;
    expect((await enrol(replaced)).statusCode).toBe(401);
    expect((await enrol(newest, key)).json().error.code).toBe('key_in_use');
    const broken = { publicKey: 'nonsense', privateKey: '' };
    expect((await enrol(newest, broken)).json().error.code).toBe('invalid_key');
    expect((await enrol(newest)).statusCode).toBe(200);
  });

  it('shuts out an agent at once, and lets a new one in', async () => {
    const { id, token } = await addHost();
    const { logs } = await startAgent(token);
    await reaches(id, 'online');
    const unused = (await owner.post(`/hosts/${id}/enrolment`)).body.token as string;
    const revoked = await owner.post(`/hosts/${id}/revoke`);
    expect(revoked.body.state).toBe('revoked');
    await waitFor(() => logs.some((line) => line.includes('shut out this agent')));
    // It keeps trying, and is refused each time.
    await waitFor(() => test.logs.some((line) => line.includes('Refused an agent')));
    expect(await stateOf(id)).toBe('revoked');
    expect((await enrol(unused)).statusCode).toBe(401);

    const fresh = (await owner.post(`/hosts/${id}/enrolment`)).body.token as string;
    await startAgent(fresh);
    await reaches(id, 'online');
  });

  it('refuses agents that cannot prove who they are', async () => {
    const { token } = await addHost();
    const key = generateAgentKey();
    const { agentId } = (await enrol(token, key)).json<{ agentId: string }>();
    expect(await connectByHand(agentId, generateAgentKey()).closed).toBe(4401);
    expect(await connectByHand('unknown', key).closed).toBe(4401);
    // A signature made for another manager, as a fake manager would collect it.
    const evil = 'https://evil.example';
    expect(await connectByHand(agentId, key, { managerUrl: evil }).closed).toBe(4401);
    expect(await connectByHand(agentId, key, { signed: evil }).closed).toBe(4401);
    expect(await connectByHand(agentId, key, { protocols: [99] }).closed).toBe(4426);

    const impatient = new WebSocket(`${url.replace('http', 'ws')}/agent/v1/connect`);
    const closed = new Promise((resolve) => impatient.on('close', resolve));
    impatient.on('open', () => {
      impatient.send(JSON.stringify({ v: 1, type: 'report', payload: {} }));
    });
    expect(await closed).toBe(4401);
  });

  it('notices an agent that went silent, or that connected twice', async () => {
    const { id, token } = await addHost();
    const key = generateAgentKey();
    const { agentId } = (await enrol(token, key)).json<{ agentId: string }>();
    const first = connectByHand(agentId, key);
    await first.welcomed;
    const second = connectByHand(agentId, key, { silent: true });
    expect(await first.closed).toBe(4409);
    await second.welcomed;
    expect(await stateOf(id)).toBe('online');
    // It answers no pings, as if the network cable was pulled.
    expect(await second.closed).toBe(1006);
    await reaches(id, 'offline');
  });

  it('shows people only the hosts that they may see', async () => {
    const mine = await addHost();
    const other = await addHost();
    const { client, id: userId } = await createUser(test, `limited-${kind}`, ['read-only']);
    const roles = (roleIds: string[], hostRoles: object[]) =>
      owner.patch(`/users/${userId}`, { roleIds, hostRoles });
    const managerHere = { roleId: 'administrator', hostId: mine.id };
    expect((await roles([], [])).status).toBe(400);
    expect((await roles([], [{ ...managerHere, hostId: 'nope' }])).body.error.code).toBe(
      'unknown_host',
    );
    expect((await roles([], [managerHere])).body.hostRoles).toEqual([managerHere]);

    const list = await client.get('/hosts');
    expect(list.body.map((host: { id: string }) => host.id)).toEqual([mine.id]);
    expect((await client.get(`/hosts/${mine.id}`)).status).toBe(200);
    expect((await client.patch(`/hosts/${mine.id}`, { name: `mine-${kind}` })).status).toBe(200);
    for (const path of ['', '/resources']) {
      expect((await client.get(`/hosts/${other.id}${path}`)).status).toBe(404);
    }
    expect((await client.delete(`/hosts/${other.id}`)).status).toBe(404);
    // A role for one host gives nothing outside it.
    expect((await client.post('/hosts', { name: 'another' })).status).toBe(403);
    expect((await client.get('/users')).status).toBe(403);
    const me = (await client.get('/auth/me')).body;
    expect(me.permissions).toEqual([]);
    expect(me.hostPermissions[mine.id]).toContain('hosts.manage');

    const cookie = [...client.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const socket = new WebSocket(`${url.replace('http', 'ws')}/api/v1/ws`, {
      headers: { cookie, origin: 'http://localhost:3000' },
    });
    const seen: { type: string; data?: { id: string } }[] = [];
    socket.on('message', (raw: Buffer) => {
      seen.push(JSON.parse(raw.toString()) as (typeof seen)[number]);
    });
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'subscribe', channel: 'hosts' }));
      socket.send(JSON.stringify({ type: 'subscribe', channel: 'jobs' }));
    });
    await waitFor(() => seen.length === 2);
    expect(seen.map((message) => message.type)).toEqual(['subscribed', 'error']);
    await owner.patch(`/hosts/${other.id}`, { name: `other-${kind}` });
    await owner.patch(`/hosts/${mine.id}`, { name: `again-${kind}` });
    await waitFor(() => seen.length === 3);
    expect(seen[2]?.data?.id).toBe(mine.id);

    // Deleting the host also takes away the role, and with it the last access.
    expect((await owner.delete(`/hosts/${mine.id}`)).status).toBe(204);
    await waitFor(() => seen.some((message) => message.type === 'unsubscribed'));
    socket.close();
    expect((await client.get('/hosts')).status).toBe(403);
    const { body: users } = await owner.get('/users');
    const limited = users.find((user: { id: string }) => user.id === userId);
    expect(limited.hostRoles).toEqual([]);
  });

  it('does not let anyone hand out more than they have', async () => {
    const { id } = await addHost();
    const { id: targetId } = await createUser(test, `target-${kind}`, ['read-only']);
    const { client } = await createUser(test, `helper-${kind}`, ['administrator']);
    const ownerHere = [{ roleId: 'owner', hostId: id }];
    const refused = await client.patch(`/users/${targetId}`, { hostRoles: ownerHere });
    expect(refused.status).toBe(403);
    expect((await owner.patch(`/users/${targetId}`, { hostRoles: ownerHere })).status).toBe(200);
    // Now the target has more than the administrator, who may no longer change it.
    expect((await client.patch(`/users/${targetId}`, { displayName: 'x' })).status).toBe(403);
  });

  it('refuses a name that is in use, and asks for a recent sign-in', async () => {
    const { id } = await addHost();
    await owner.patch(`/hosts/${id}`, { name: `taken-${kind}` });
    const again = await owner.post('/hosts', { name: `taken-${kind}` });
    expect(again.body.error.code).toBe('name_taken');
    const stale = await test.signedIn('ada');
    await test.context.db.updateTable('sessions').set({ authenticated_at: 1 }).execute();
    for (const path of ['enrolment', 'revoke']) {
      const response = await stale.post(`/hosts/${id}/${path}`);
      expect(response.body.error.code).toBe('reauthentication_required');
    }
    owner = await test.signedIn('ada');
  });

  it('registers this server by itself, once', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'lm-local-'));
    cleanUps.push(() => rm(folder, { recursive: true, force: true }));
    const file = join(folder, 'shared', 'token');
    const { hosts } = test.context;
    cleanUps.push(() => {
      stopOffering();
      return Promise.resolve();
    });
    const stopOffering = await hosts.offerLocalToken(file);
    const local = async () => {
      const hosts = (await owner.get('/hosts')).body as { id: string; local: boolean }[];
      return hosts.filter((host) => host.local);
    };
    expect(await local()).toMatchObject([{ name: 'This server', state: 'waiting' }]);
    const token = await readFile(file, 'utf8');
    expect((await enrol(token)).statusCode).toBe(200);

    // After a restart the token is gone, because the agent no longer needs one.
    (await hosts.offerLocalToken(file))();
    await expect(stat(file)).rejects.toThrow('ENOENT');
    const [host] = await local();
    await owner.delete(`/hosts/${host?.id ?? ''}`);
    (await hosts.offerLocalToken(file))();
    expect(await local()).toEqual([]);
  });
});
