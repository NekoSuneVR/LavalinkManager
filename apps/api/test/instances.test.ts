import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLogger, Redactor } from '@lavalink-manager/crypto';
import {
  defaultSettings,
  type Instance,
  type InstanceSettings,
  type Job,
  LABELS,
} from '@lavalink-manager/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { runAgent } from '../../agent/src/agent.js';
import { digestOf, FakeDocker } from '../../agent/test/fake-docker.js';
import { FakeUpstream, makeServerJar } from './fake-upstream.js';
import {
  type Client,
  createTestApp,
  createUser,
  databaseKinds,
  type TestApp,
  waitFor,
} from './helpers.js';

const IMAGE = 'lavalink-devs/lavalink';

describe.each(databaseKinds)('Instances on %s', (kind) => {
  let test: TestApp;
  let owner: Client;
  let engine: FakeDocker;
  let upstream: FakeUpstream;
  let hostId: string;
  let url: string;
  let dataFolder: string;
  let stopAgent: () => Promise<void>;
  const digests = new Map<string, string>();

  const startAgent = (token: string) => {
    const stopping = new AbortController();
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
      createLogger('info', new Redactor(), { write: () => undefined }),
      stopping.signal,
      { retryMs: 20, maxRetryMs: 100, refusedMs: 50, tokenMs: 20 },
    );
    stopAgent = async () => {
      stopping.abort();
      await running;
    };
  };
  const hostIs = (state: string) =>
    waitFor(async () => (await owner.get(`/hosts/${hostId}`)).body.state === state);

  beforeAll(async () => {
    upstream = await new FakeUpstream().start();
    for (const version of ['4.2.2', '4.3.0']) {
      upstream.release('lavalink-devs/Lavalink', version);
      digests.set(version, upstream.image(IMAGE, version));
    }
    upstream.image(IMAGE, '4.3.0-alpine', { architectures: ['arm64'] });
    test = await createTestApp(kind, {
      upstream: upstream.options,
      agentTimings: { heartbeatMs: 1000, silenceMs: 5000 },
      lifecycleTimings: { pollMs: 10, startMs: 2000, unreachableMs: 500 },
      jobTimings: { pollMs: 10, leaseMs: 3000, retryBaseMs: 10 },
    });
    owner = await test.signedIn('ada');
    url = await test.app.listen({ host: '127.0.0.1', port: 0 });
    (test.context.config.agentUrls as string[]).push(url);
    engine = await new FakeDocker().start();
    dataFolder = await mkdtemp(join(tmpdir(), 'lm-agent-'));
    test.context.jobs.start();

    const created = await owner.post('/hosts', { name: 'Server' });
    hostId = created.body.host.id as string;
    startAgent(created.body.enrolment.token as string);
    await hostIs('online');
    const refresh = await owner.post('/jobs', { type: 'versions.refresh' });
    await finished(refresh.body as Job);
  });
  afterEach(() => {
    engine.brokenImages.clear();
    engine.startError = null;
    engine.holdDownloads = false;
  });
  afterAll(async () => {
    await stopAgent();
    await test.app.close();
    await engine.stop();
    await upstream.stop();
    await rm(dataFolder, { recursive: true, force: true });
    await rm(test.context.config.artifactFolder, { recursive: true, force: true });
  });

  async function finished(job: Job): Promise<Job> {
    let latest = job;
    await waitFor(async () => {
      latest = (await owner.get(`/jobs/${job.id}`)).body as Job;
      return ['succeeded', 'failed', 'cancelled'].includes(latest.state);
    }, 15_000);
    return latest;
  }
  const get = async (id: string) => (await owner.get(`/instances/${id}`)).body as Instance;
  const idle = async (id: string) => {
    await waitFor(async () => (await get(id)).activity === null, 15_000);
    return get(id);
  };
  const create = async (name: string, more: object = {}) => {
    const created = await owner.post('/instances', { hostId, name, ...more });
    expect(created.status, created.text).toBe(201);
    return idle(created.body.id as string);
  };
  const act = async (id: string, action: string) => {
    const started = await owner.post(`/instances/${id}/actions`, { action });
    expect(started.status, started.text).toBe(202);
    const job = await finished(started.body as Job);
    return { job, instance: await get(id) };
  };
  const change = async (
    instance: Instance,
    settings: Partial<InstanceSettings>,
    more: object = {},
  ) =>
    owner.put(`/instances/${instance.id}/settings`, {
      software: instance.software,
      settings: { ...instance.settings, ...settings },
      bindings: instance.bindings,
      revision: instance.revision,
      ...more,
    });
  const containersOf = (id: string) =>
    engine.containers.filter((item) => item.Labels[LABELS.instance] === id);
  const only = (id: string) => {
    const [container, ...more] = containersOf(id);
    if (!container || more.length > 0) throw new Error(`Found ${containersOf(id).length}`);
    return container;
  };
  const imageId = (version: string) =>
    digestOf(`image ghcr.io/${IMAGE}@${digests.get(version) ?? ''}`);
  const configOf = (id: string) =>
    only(id).files.get('/opt/Lavalink/application.yml')?.content.toString() ?? '';
  const remove = async (id: string, query = '') => {
    const deleted = await owner.delete(`/instances/${id}${query}`);
    expect(deleted.status, deleted.text).toBe(202);
    expect((await finished(deleted.body as Job)).state).toBe('succeeded');
  };

  it('creates and starts an instance with safe defaults', async () => {
    const instance = await create('Music', { tags: ['Main', 'main', 'eu'] });
    expect(instance.problem).toBeNull();
    expect(instance).toMatchObject({
      state: 'running',
      tags: ['eu', 'main'],
      pending: [],
      deployed: { version: '4.3.0', server: 'v4', verified: true },
    });
    expect(instance.bindings).toMatchObject([{ address: '127.0.0.1', exposure: 'local' }]);

    const container = only(instance.id);
    expect(container.Name).toMatch(/^lavalink-music-/);
    const body = container.body as {
      Env: string[];
      HostConfig: { Memory: number; PortBindings: Record<string, object[]> };
    };
    expect(body.HostConfig.Memory).toBe(1024 * 1024 * 1024);
    expect(body.Env).toContain('JAVA_TOOL_OPTIONS=-Xmx614m');
    expect(body.HostConfig.PortBindings['2333/tcp']).toHaveLength(1);

    // The password is strong, reaches the server, and is shown nowhere else.
    const revealed = await owner.post(`/instances/${instance.id}/password/reveal`);
    const password = revealed.body.password as string;
    expect(password.length).toBeGreaterThan(40);
    expect(configOf(instance.id)).toContain(password);
    expect(JSON.stringify(container.body)).not.toContain(password);
    expect(test.logs.join('')).not.toContain(password);
    const audit = await owner.get('/audit');
    expect(audit.text).toContain('instance.password-viewed');
    expect(audit.text).not.toContain(password);
    expect((await owner.get('/secrets')).text).not.toContain(instance.id);

    const status = await owner.get(`/instances/${instance.id}/status`);
    expect(status.body).toMatchObject({ state: 'answers', stats: { players: 3 } });
    await remove(instance.id);
    expect(containersOf(instance.id)).toEqual([]);
    expect((await owner.get(`/instances/${instance.id}`)).status).toBe(404);
  });

  it('runs several side by side, and changes only the one that is meant', async () => {
    const first = await create('First');
    const second = await create('Second');
    expect(first.bindings[0]?.port).not.toBe(second.bindings[0]?.port);
    const before = only(second.id);

    expect((await act(first.id, 'restart')).instance.state).toBe('running');
    expect((await act(first.id, 'stop')).instance.state).toBe('stopped');
    expect((await act(first.id, 'start')).instance.state).toBe('running');
    expect((await act(first.id, 'kill')).instance.state).toBe('stopped');
    const changed = await change(await get(first.id), { memoryMb: 2048 });
    expect(changed.body.pending).toEqual(['resources']);
    const oldContainer = only(first.id).Id;
    const { instance } = await act(first.id, 'start');
    expect(instance).toMatchObject({ state: 'running', pending: [] });
    expect(only(first.id).Id).not.toBe(oldContainer);

    // The same container, and nobody touched it.
    expect(only(second.id)).toBe(before);
    expect(before.State).toBe('running');
    expect(engine.requests.filter((item) => item.path.includes(before.Id))).not.toContainEqual(
      expect.objectContaining({ path: expect.stringMatching(/stop|restart|kill/) as string }),
    );
    await remove(first.id);
    await remove(second.id);
  });

  it('goes back to the old container when the new one does not work', async () => {
    const instance = await create('Careful', {
      software: {
        distributionId: 'official',
        platformIds: ['discord'],
        variant: null,
        version: { mode: 'pinned', version: '4.2.2', digest: null },
      },
    });
    const old = only(instance.id);
    engine.brokenImages.add(imageId('4.3.0'));
    const software = {
      ...instance.software,
      version: { mode: 'channel' as const, channel: 'stable' as const },
    };
    expect((await change(instance, {}, { software, apply: true })).status).toBe(200);
    const after = await idle(instance.id);
    expect(after.problem?.message).toContain('exit code 1');
    expect(after).toMatchObject({
      state: 'running',
      pending: ['version'],
      deployed: { version: '4.2.2' },
    });
    expect(only(instance.id)).toBe(old);

    // A repeated job does not start in the middle of something that was undone.
    const [job] = (await owner.get(`/instances/${instance.id}/jobs`)).body as Job[];
    await owner.post(`/jobs/${job?.id ?? ''}/retry`);
    expect((await idle(instance.id)).problem?.message).toContain('was undone');
    expect(only(instance.id)).toBe(old);

    engine.brokenImages.clear();
    const { instance: updated } = await act(instance.id, 'apply');
    expect(updated).toMatchObject({ problem: null, deployed: { version: '4.3.0' } });
    expect(only(instance.id)).not.toBe(old);
    await remove(instance.id);
  });

  it('puts everything back when the job is cancelled', async () => {
    const instance = await create('Cancelled');
    const old = only(instance.id);
    engine.images.length = 0;
    engine.holdDownloads = true;
    const started = await owner.post(`/instances/${instance.id}/actions`, { action: 'recreate' });
    const pulls = () => engine.countOf('POST', /^\/images\/create$/);
    const before = pulls();
    await waitFor(() => engine.requests.at(-1)?.path === '/images/create' || pulls() > before);
    const busy = await owner.post(`/instances/${instance.id}/actions`, { action: 'stop' });
    expect(busy.body.error.code).toBe('busy');
    const cancelled = await owner.post(`/jobs/${started.body.id}/cancel`);
    expect(cancelled.body.state).toBe('cancelled');
    engine.holdDownloads = false;
    expect(only(instance.id)).toBe(old);
    expect((await get(instance.id)).state).toBe('running');
    expect((await act(instance.id, 'recreate')).job.state).toBe('succeeded');
    await remove(instance.id);
  });

  it('waits for a host that is away, and then goes on', async () => {
    const instance = await create('Patient');
    await stopAgent();
    await hostIs('offline');
    expect((await get(instance.id)).state).toBe('unknown');
    const started = await owner.post(`/instances/${instance.id}/actions`, { action: 'restart' });
    await waitFor(async () => {
      const job = (await owner.get(`/jobs/${started.body.id}`)).body as Job;
      return job.attempts >= 2;
    });
    startAgent('');
    await hostIs('online');
    expect((await finished(started.body as Job)).state).toBe('succeeded');
    expect((await get(instance.id)).state).toBe('running');
    await remove(instance.id);
  });

  it('keeps storage unless it should go too', async () => {
    const settings = { ...defaultSettings, storage: ['/opt/Lavalink/plugins'] };
    const instance = await create('Stored', { settings });
    const [volume] = engine.volumes;
    expect(volume?.Name).toMatch(/^lavalink-stored-/);
    expect(only(instance.id).files.has('/opt/Lavalink/plugins')).toBe(true);

    // Without the folder the data stays, and it is there again afterwards.
    await change(instance, { storage: [] }, { apply: true });
    const without = await idle(instance.id);
    expect(without.problem).toBeNull();
    expect(engine.volumes).toHaveLength(1);
    await change(without, { storage: ['/opt/Lavalink/plugins'] }, { apply: true });
    expect((await idle(instance.id)).problem).toBeNull();
    expect(engine.volumes).toEqual([volume]);

    await remove(instance.id, '?storage=true');
    expect(engine.volumes).toEqual([]);
    const second = await create('Stored', { settings });
    await remove(second.id);
    expect(engine.volumes).toHaveLength(1);
    engine.volumes.length = 0;
  });

  it('refuses ports that are taken, also through wildcards', async () => {
    const reserved = await owner.post(`/hosts/${hostId}/reservations`, {
      address: '0.0.0.0',
      port: 2400,
      note: 'Bot',
    });
    expect(reserved.status).toBe(200);
    const binding = { address: '127.0.0.1', port: 2400, containerPort: null, protocol: 'tcp' };
    const refused = await owner.post('/instances', { hostId, name: 'Taken', bindings: [binding] });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('reservation (Bot)');

    await owner.put(`/hosts/${hostId}/port-range`, { from: 2399, to: 2401 });
    const automatic = { ...binding, port: null };
    const instance = await create('Between', { bindings: [automatic, automatic], start: false });
    expect(instance.state).toBe('new');
    expect(instance.bindings.map(({ port }) => port)).toEqual([2399, 2401]);
    const full = await owner.post('/instances', { hostId, name: 'Full', bindings: [automatic] });
    expect(full.body.error.message).toContain('No port between 2399 and 2401 is free');

    const network = (await owner.get(`/hosts/${hostId}/network`)).body;
    expect(network.allocations).toMatchObject([
      { port: 2399, instance: { name: 'Between' } },
      { port: 2400, reserved: true, note: 'Bot' },
      { port: 2401 },
    ]);
    await owner.delete(`/hosts/${hostId}/reservations/${network.allocations[1].id}`);
    await owner.put(`/hosts/${hostId}/port-range`, { from: 2333, to: 2432 });
    await remove(instance.id);
    expect((await owner.get(`/hosts/${hostId}/network`)).body.allocations).toEqual([]);
  });

  it('asks before people on the internet can connect', async () => {
    const bindings = [{ address: '0.0.0.0', port: null, containerPort: null, protocol: 'tcp' }];
    const request = { hostId, name: 'Open', bindings, start: false };
    const refused = await owner.post('/instances', request);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('confirm_exposure');
    const check = await owner.post('/instances/check', { hostId, bindings });
    expect(check.body).toMatchObject({ problems: [], exposed: true, version: '4.3.0' });

    const instance = await create('Open', { ...request, confirmExposure: true });
    expect((await owner.get('/audit')).text).toContain('instance.exposed');
    // Agreed once, so other changes do not ask again.
    expect((await change(instance, { memoryMb: 512 })).status).toBe(200);
    // A copy never becomes public by itself.
    const copy = await owner.post(`/instances/${instance.id}/clone`, { name: 'Copy', hostId });
    expect(copy.status, copy.text).toBe(201);
    expect(copy.body.bindings).toMatchObject([{ address: '127.0.0.1' }]);
    expect(copy.body.settings.memoryMb).toBe(512);
    await remove(copy.body.id as string);
    await remove(instance.id);
  });

  it('refuses images for another processor', async () => {
    const software = {
      distributionId: 'official',
      platformIds: ['discord'],
      variant: 'alpine',
      version: { mode: 'channel', channel: 'stable' },
    };
    const check = await owner.post('/instances/check', { hostId, software });
    expect(check.body.problems).toEqual(['This image is for arm64, but the host has amd64.']);
    const instance = await create('Wrong', { software });
    expect(instance).toMatchObject({ state: 'new', deployed: null });
    expect(instance.problem?.message).toContain('the host has amd64');
    expect(containersOf(instance.id)).toEqual([]);
    await remove(instance.id);
  });

  it('warns when a host is too small', async () => {
    const settings = { ...defaultSettings, memoryMb: 1_000_000, cpus: 1000 };
    const check = await owner.post('/instances/check', { hostId, settings });
    expect(check.body.problems).toEqual([]);
    expect((check.body.warnings as string[]).join(' ')).toMatch(/only \d+ MB of memory/);
    expect((check.body.warnings as string[]).join(' ')).toMatch(/only \d+ processor threads/);
  });

  it('exports without passwords, and imports again', async () => {
    const proxy = { host: 'proxy.example.com', port: 3128, user: 'me' };
    const original = await create('Exported', {
      settings: { ...defaultSettings, proxy },
      proxyPassword: 'proxy-password-1',
    });
    expect(configOf(original.id)).toContain('proxyPassword: proxy-password-1');
    const { body: data, text } = await owner.get(`/instances/${original.id}/export`);
    expect(text).not.toContain('proxy-password-1');
    const imported = await owner.post('/instances/import', { hostId, name: 'Imported', data });
    expect(imported.status, imported.text).toBe(201);
    expect(imported.body).toMatchObject({
      state: 'new',
      hasProxyPassword: false,
      settings: { proxy },
    });
    // Its old port is taken by the original.
    expect(imported.body.bindings[0].port).not.toBe(original.bindings[0]?.port);

    // A stored password does not follow to a server of somebody's choice.
    const moved = await change(original, { proxy: { ...proxy, host: 'evil.example.com' } });
    expect(moved.body.error.code).toBe('proxy_password_needed');
    await remove(imported.body.id as string);
    await remove(original.id);
  });

  it('refuses changes that are based on old settings', async () => {
    const instance = await create('Edited', { start: false });
    expect((await change(instance, { cpus: 2 })).status).toBe(200);
    expect((await change(instance, { cpus: 3 })).body.error.code).toBe('stale');
    expect((await get(instance.id)).settings.cpus).toBe(2);
    await remove(instance.id);
  });

  it('changes the password with the next container', async () => {
    const instance = await create('Password');
    const changed = await owner.put(`/instances/${instance.id}/password`, {
      password: 'a-better-password',
    });
    expect(changed.body.pending).toEqual(['passwords']);
    expect(changed.text).not.toContain('a-better-password');
    expect(configOf(instance.id)).not.toContain('a-better-password');
    await act(instance.id, 'restart');
    expect(configOf(instance.id)).toContain('a-better-password');
    await remove(instance.id);
  });

  it('uses networks of its own, with fixed addresses', async () => {
    const network = await owner.post(`/hosts/${hostId}/networks`, {
      name: 'music',
      subnet: '172.30.5.0/24',
    });
    expect(network.status, network.text).toBe(201);
    const networkId = network.body.id as string;
    const custom = (ipv4: string | null) => ({
      ...defaultSettings,
      network: {
        ...defaultSettings.network,
        mode: 'custom',
        networkId,
        ipv4,
        dns: ['2606:4700:4700::1111'],
        aliases: ['lavalink'],
      },
    });
    const outside = await owner.post('/instances', {
      hostId,
      name: 'Outside',
      settings: custom('10.0.0.5'),
    });
    expect(outside.body.error.message).toContain('not inside 172.30.5.0/24');
    const instance = await create('Inside', { settings: custom('172.30.5.10'), bindings: [] });
    expect(instance).toMatchObject({ state: 'running', bindings: [] });
    const body = only(instance.id).body as {
      NetworkingConfig: { EndpointsConfig: Record<string, object> };
    };
    expect(body.NetworkingConfig.EndpointsConfig.music).toMatchObject({
      Aliases: ['lavalink'],
      IPAMConfig: { IPv4Address: '172.30.5.10' },
    });
    const same = await owner.post('/instances', {
      hostId,
      name: 'Same',
      settings: custom('172.30.5.10'),
    });
    expect(same.body.error.message).toContain('belongs to the instance Inside');

    const inUse = await owner.delete(`/hosts/${hostId}/networks/${networkId}`);
    expect(inUse.body.error.code).toBe('in_use');
    await remove(instance.id);
    expect((await owner.delete(`/hosts/${hostId}/networks/${networkId}`)).status).toBe(204);
    expect(engine.networks.map(({ Name }) => Name)).toEqual(['bridge']);
  });

  it('runs in the network of the host', async () => {
    const network = { ...defaultSettings.network, mode: 'host' };
    const instance = await create('On host', { settings: { ...defaultSettings, network } });
    const { port } = instance.bindings[0] ?? { port: 0 };
    expect(instance).toMatchObject({ state: 'running', deployed: { verified: true } });
    expect(configOf(instance.id)).toContain(`port: ${port}`);
    expect(configOf(instance.id)).toContain('address: 127.0.0.1');
    // Its own port is not in its way.
    expect((await act(instance.id, 'recreate')).job.error).toBeNull();
    await remove(instance.id);
  });

  it('runs a server that is only a JAR file', async () => {
    const jar = makeServerJar('4.2.2', 'fork');
    const sha256 = createHash('sha256').update(jar).digest('hex');
    const address = `http://${upstream.options.allowedPrivateHosts?.[0] ?? ''}/fork.jar`;
    upstream.release('someone/fork', '4.2.2', {
      assets: [
        {
          name: 'Lavalink.jar',
          size: jar.length,
          digest: `sha256:${sha256}`,
          browser_download_url: 'https://github.com/someone/fork/Lavalink.jar',
        },
      ],
    });
    upstream.override = (request, response) => {
      if (request.url !== '/fork.jar') return false;
      response.end(jar);
      return true;
    };
    const build = await owner.post('/distributions', {
      name: 'Fork',
      repository: 'someone/fork',
      followsLavalinkVersions: true,
      trusted: true,
    });
    expect(build.status, build.text).toBe(201);
    const id = build.body.id as string;
    await test.context.db.updateTable('distribution_checks').set({ checked_at: 0 }).execute();
    await finished((await owner.post('/jobs', { type: 'versions.refresh' })).body as Job);

    // Only https is accepted from GitHub, and the test server has none.
    const setUrl = (value: string) =>
      test.context.db
        .updateTable('release_files')
        .set({ url: value })
        .where('sha256', '=', sha256)
        .execute();
    await setUrl(address);
    const instance = await create('Forked', {
      software: {
        distributionId: id,
        platformIds: ['discord'],
        variant: null,
        version: { mode: 'channel', channel: 'stable' },
      },
    });
    expect(instance.problem).toBeNull();
    expect(instance).toMatchObject({ state: 'running', deployed: { version: '4.2.2' } });
    expect(instance.deployed?.source).toContain('Lavalink.jar');
    const container = only(instance.id);
    expect(container.files.get('/opt/Lavalink/Lavalink.jar')?.content.equals(jar)).toBe(true);
    expect(container.body).toMatchObject({ User: '322:322' });

    // The file stays known after the next look at the releases.
    upstream.override = null;
    await setUrl('https://github.com/someone/fork/Lavalink.jar');
    await test.context.db.updateTable('distribution_checks').set({ checked_at: 0 }).execute();
    await finished((await owner.post('/jobs', { type: 'versions.refresh' })).body as Job);
    expect((await act(instance.id, 'rebuild')).job.error).toBeNull();
    expect((await test.app.inject({ url: '/agent/v1/files/unknown' })).statusCode).toBe(404);
    await remove(instance.id);
  });

  it('tests connections, and explains what it cannot see', async () => {
    const instance = await create('Connected');
    const answer = await owner.post(`/instances/${instance.id}/connectivity`);
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body.results).toMatchObject([
      { from: 'host', outcome: 'reachable' },
      { from: 'manager', outcome: 'not-tested' },
    ]);
    await act(instance.id, 'stop');
    const stopped = await owner.post(`/instances/${instance.id}/connectivity`);
    expect(stopped.body.error.code).toBe('not_running');
    await remove(instance.id);
  });

  it('shows and allows only what a role for one instance covers', async () => {
    const mine = await create('Mine');
    const other = await create('Other');
    const { client, id } = await createUser(test, `limited-${kind}`, ['read-only']);
    const created = await owner.patch(`/users/${id}`, {
      roleIds: [],
      instanceRoles: [{ roleId: 'server-manager', instanceId: mine.id }],
    });
    expect(created.status, created.text).toBe(200);
    const me = (await client.get('/auth/me')).body;
    expect(me.permissions).toEqual([]);
    expect(me.instancePermissions[mine.id]).toContain('instances.manage');

    const seen = (await client.get('/instances')).body as Instance[];
    expect(seen.map(({ name }) => name)).toEqual(['Mine']);
    expect((await client.get(`/instances/${other.id}`)).status).toBe(404);
    const refused = await client.post(`/instances/${other.id}/actions`, { action: 'stop' });
    expect(refused.status).toBe(404);
    const stop = await client.post(`/instances/${mine.id}/actions`, { action: 'stop' });
    expect(stop.status).toBe(202);
    await idle(mine.id);
    expect((await client.post('/instances', { hostId, name: 'New' })).status).toBe(404);
    expect((await client.get(`/hosts/${hostId}/network`)).status).toBe(404);

    await remove(mine.id);
    expect((await owner.get('/users')).body.find((u: { id: string }) => u.id === id)).toMatchObject(
      { instanceRoles: [] },
    );
    await remove(other.id);
  });

  it('keeps people without network rights on the host itself', async () => {
    const role = await owner.post('/roles', {
      name: `Creator ${kind}`,
      description: '',
      permissions: ['instances.read', 'instances.operate', 'instances.manage', 'hosts.read'],
    });
    const { client } = await createUser(test, `creator-${kind}`, [role.body.id as string]);
    const bindings = [{ address: '0.0.0.0', port: null, containerPort: null, protocol: 'tcp' }];
    const request = { hostId, name: 'Plain', start: false };
    const refused = await client.post('/instances', {
      ...request,
      bindings,
      confirmExposure: true,
    });
    expect(refused.status).toBe(403);
    const created = await client.post('/instances', request);
    expect(created.status, created.text).toBe(201);
    // An open port that an administrator set stays, and the rest can still be changed.
    const instance = created.body as Instance;
    const opened = await change(instance, {}, { bindings, confirmExposure: true });
    expect(opened.status, opened.text).toBe(200);
    const body = {
      software: opened.body.software,
      settings: { ...opened.body.settings, cpus: 2 },
      bindings: [{ ...opened.body.bindings[0], containerPort: null }],
      revision: opened.body.revision,
    };
    const changed = await client.put(`/instances/${instance.id}/settings`, body);
    expect(changed.status, changed.text).toBe(200);
    await remove(instance.id);
  });

  it('lets only managers act during maintenance', async () => {
    const instance = await create('Serviced');
    const role = await owner.post('/roles', {
      name: `Operator ${kind}`,
      description: '',
      permissions: ['instances.read', 'instances.operate'],
    });
    const { client } = await createUser(test, `operator-${kind}`, [role.body.id as string]);
    await owner.patch(`/instances/${instance.id}`, { maintenance: 'New disk' });
    const refused = await client.post(`/instances/${instance.id}/actions`, { action: 'stop' });
    expect(refused.body.error).toMatchObject({ code: 'maintenance' });
    expect(refused.body.error.message).toContain('New disk');
    expect((await act(instance.id, 'stop')).job.state).toBe('succeeded');
    await owner.patch(`/instances/${instance.id}`, { maintenance: null });
    const started = await client.post(`/instances/${instance.id}/actions`, { action: 'start' });
    expect(started.status).toBe(202);
    await idle(instance.id);
    await remove(instance.id);
  });

  it('sorts instances into groups', async () => {
    const group = await owner.post('/instance-groups', { name: 'Europe' });
    expect(group.status).toBe(201);
    const groupId = group.body.id as string;
    const twice = await owner.post('/instance-groups', { name: 'Europe' });
    expect(twice.body.error.code).toBe('name_taken');
    const instance = await create('Grouped', { groupId, start: false });
    expect(instance.group).toEqual({ id: groupId, name: 'Europe' });
    expect((await owner.get('/instance-groups')).body).toMatchObject([{ instanceCount: 1 }]);
    const taken = await owner.post('/instances', { hostId, name: 'Grouped' });
    expect(taken.body.error.code).toBe('name_taken');
    expect((await owner.delete(`/instance-groups/${groupId}`)).status).toBe(204);
    expect((await get(instance.id)).group).toBeNull();
    const renamed = await owner.patch(`/instances/${instance.id}`, { name: 'Renamed' });
    expect(renamed.body.name).toBe('Renamed');
    await remove(instance.id);
  });

  it('notices a container that somebody removed, and can make it again', async () => {
    const instance = await create('Gone');
    engine.containers.splice(engine.containers.indexOf(only(instance.id)), 1);
    await owner.post(`/hosts/${hostId}/refresh`);
    expect((await get(instance.id)).state).toBe('missing');
    expect((await act(instance.id, 'start')).instance.state).toBe('running');
    await remove(instance.id);
  });

  it('forgets an instance only when its host is away', async () => {
    const instance = await create('Lost');
    const online = await owner.delete(`/instances/${instance.id}?forget=true`);
    expect(online.body.error.code).toBe('host_online');
    await stopAgent();
    await hostIs('offline');
    expect((await owner.delete(`/instances/${instance.id}?forget=true`)).status).toBe(204);
    expect((await owner.get(`/instances/${instance.id}`)).status).toBe(404);
    expect(containersOf(instance.id)).toHaveLength(1);
    startAgent('');
    await hostIs('online');
  });
});
