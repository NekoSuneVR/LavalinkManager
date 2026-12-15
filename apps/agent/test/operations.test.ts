import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { createLogger, Redactor } from '@lavalink-manager/crypto';
import {
  hostReportSchema,
  LABELS,
  type OperationInput,
  type OperationName,
  type OperationResult,
} from '@lavalink-manager/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runScenario } from '../live/scenario.js';
import { Docker } from '../src/docker.js';
import { OperationError } from '../src/errors.js';
import { readReport } from '../src/report.js';
import { Runner } from '../src/runner.js';
import { digestOf, FakeDocker } from './fake-docker.js';

const MANAGER = 'manager-1';
const LAVALINK = 'ghcr.io/lavalink-devs/lavalink';
const DIGEST = digestOf('lavalink');

/** Files that the manager offers, by ticket. */
const offered = new Map<string, Buffer>();
let engine: FakeDocker;
let docker: Docker;
let folder: string;
let runner: Runner;
let logs: string[];
let progress: string[];

const newRunner = () => {
  const logger = createLogger('debug', new Redactor(), { write: (line) => void logs.push(line) });
  const created = new Runner(docker, MANAGER, folder, logger, (ticket) => {
    const content = offered.get(ticket);
    if (!content) return Promise.reject(new OperationError('failed', 'No such file'));
    return Promise.resolve(Readable.from([content.subarray(0, 600), content.subarray(600)]));
  });
  connect(created);
  return created;
};
const waiting = new Map<string, (result: OperationResult) => void>();
function connect(target: Runner) {
  target.link = {
    result: (id, result) => waiting.get(id)?.(result),
    progress: (_id, percent) => void progress.push(String(percent)),
    sendReport: () => Promise.resolve(),
  };
}

let counter = 0;
function run<N extends OperationName>(
  operation: N,
  input: OperationInput<N>,
  { operationId = `op-${(counter += 1)}`, timeoutMs = 5000, on = runner } = {},
): Promise<OperationResult> {
  return new Promise((resolve, reject) => {
    waiting.set(operationId, resolve);
    on.handle({ operationId, operation, input, timeoutMs }).catch(reject);
  });
}
async function outputOf<T>(result: Promise<OperationResult>): Promise<T> {
  const finished = await result;
  if (!finished.ok) throw new Error(`${finished.code}: ${finished.message}`);
  return finished.output as T;
}
const pull = () =>
  outputOf<{ imageId: string }>(
    run('image.pull', { reference: `${LAVALINK}:4.3.0`, digest: DIGEST }),
  );
const spec = (imageId: string, more = {}): OperationInput<'container.create'> => ({
  name: 'lavalink-one',
  imageId,
  instanceId: 'instance-1',
  labels: {},
  env: { LAVALINK_SERVER_PASSWORD: 'a very secret value' },
  hostNetwork: false,
  dns: [],
  runJar: false,
  ports: [{ containerPort: 2333, protocol: 'tcp', hostAddress: '127.0.0.1', hostPort: 2333 }],
  network: null,
  volumes: [],
  memoryBytes: 512 * 1024 * 1024,
  cpus: 1.5,
  maxProcesses: 512,
  restart: 'unless-stopped',
  stopTimeoutSeconds: 30,
  ...more,
});
const network = (name: string) => ({
  name,
  subnet: null,
  gateway: null,
  ipv6: false,
  outboundIpv4: null,
});
const ours = { [LABELS.managed]: 'true', [LABELS.manager]: MANAGER };

beforeEach(async () => {
  engine = await new FakeDocker().start();
  docker = new Docker(engine.socketPath);
  folder = await mkdtemp(join(tmpdir(), 'lm-agent-'));
  logs = [];
  progress = [];
  runner = newRunner();
});
afterEach(async () => {
  await engine.stop();
  await rm(folder, { recursive: true, force: true });
});

describe('containers', () => {
  it('goes through the whole life of a container', async () => {
    const { imageId } = await pull();
    const { id: networkId } = await outputOf<{ id: string }>(
      run('network.create', { ...network('lm-net'), outboundIpv4: '203.0.113.5' }),
    );
    expect(engine.networks.at(-1)?.Options).toEqual({
      'com.docker.network.host_ipv4': '203.0.113.5',
    });
    await outputOf(run('volume.create', { name: 'lm-data' }));
    const { id } = await outputOf<{ id: string }>(
      run(
        'container.create',
        spec(imageId, {
          network: { id: networkId, ipv4: '172.30.0.5', aliases: ['one'] },
          labels: { 'traefik.enable': 'true' },
          dns: ['9.9.9.9'],
          volumes: [{ name: 'lm-data', path: '/opt/Lavalink/plugins', readOnly: false }],
        }),
        { operationId: 'create-1' },
      ),
    );

    const request = engine.requests.find((item) => item.path === '/containers/create');
    expect(request?.query).toEqual({ name: 'lavalink-one' });
    expect(request?.body).toEqual({
      Image: imageId,
      Env: ['LAVALINK_SERVER_PASSWORD=a very secret value'],
      Labels: {
        'traefik.enable': 'true',
        ...ours,
        [LABELS.operation]: 'create-1',
        [LABELS.instance]: 'instance-1',
      },
      ExposedPorts: { '2333/tcp': {} },
      StopTimeout: 30,
      HostConfig: {
        PortBindings: { '2333/tcp': [{ HostIp: '127.0.0.1', HostPort: '2333' }] },
        Mounts: [
          { Type: 'volume', Source: 'lm-data', Target: '/opt/Lavalink/plugins', ReadOnly: false },
        ],
        NetworkMode: 'lm-net',
        Dns: ['9.9.9.9'],
        RestartPolicy: { Name: 'unless-stopped' },
        Memory: 536_870_912,
        NanoCpus: 1_500_000_000,
        PidsLimit: 512,
        Privileged: false,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
      },
      NetworkingConfig: {
        EndpointsConfig: {
          'lm-net': { Aliases: ['one'], IPAMConfig: { IPv4Address: '172.30.0.5' } },
        },
      },
    });

    const inspect = () =>
      outputOf<{ state: string; startedAt: string | null }>(run('container.inspect', { id }));
    expect(await inspect()).toMatchObject({ state: 'created', startedAt: null });
    await outputOf(run('container.start', { id }));
    // Docker answers 304 when there is nothing to do.
    await outputOf(run('container.start', { id }));
    expect(await inspect()).toMatchObject({
      name: 'lavalink-one',
      state: 'running',
      instanceId: 'instance-1',
    });
    expect(await run('container.remove', { id })).toMatchObject({ ok: false, code: 'conflict' });
    await outputOf(run('container.restart', { id, timeoutSeconds: 10 }));
    await outputOf(run('container.stop', { id, timeoutSeconds: 10 }));
    await outputOf(run('container.start', { id }));
    await outputOf(run('container.kill', { id }));
    await outputOf(run('container.remove', { id }));
    expect(engine.containers).toEqual([]);
    // Already gone counts as done.
    await outputOf(run('container.remove', { id }));
    await outputOf(run('network.remove', { id: networkId }));
    await outputOf(run('volume.remove', { name: 'lm-data' }));
    await outputOf(run('image.remove', { imageId }));
    expect(engine.volumes).toEqual([]);
    expect(engine.images).toEqual([]);

    // Passwords reach Docker, and nothing else.
    const stored = await readFile(join(folder, 'results.json'), 'utf8');
    expect(`${stored}${logs.join('')}`).not.toContain('a very secret value');
  });

  it.each([
    ['without labels', {}],
    ['of another manager', { ...ours, [LABELS.manager]: 'manager-2' }],
    ['with only half of the labels', { [LABELS.manager]: MANAGER }],
  ])('never touches a container %s', async (_name, labels) => {
    const { Id: id } = engine.addContainer('someone-else', labels);
    const attempts = [
      run('container.inspect', { id }),
      run('container.start', { id }),
      run('container.stop', { id, timeoutSeconds: 1 }),
      run('container.restart', { id, timeoutSeconds: 1 }),
      run('container.kill', { id }),
      run('container.remove', { id }),
    ];
    for (const attempt of attempts) {
      expect(await attempt).toMatchObject({ ok: false, code: 'not_managed' });
    }
    expect(engine.requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('never touches networks, volumes or images of others', async () => {
    engine.networks.push({ Id: 'b'.repeat(64), Name: 'other-net', Labels: {} });
    engine.volumes.push({ Name: 'other-data', Labels: {} });
    const image = { Id: digestOf('theirs'), Architecture: 'amd64', reference: `x@${DIGEST}` };
    engine.images.push(image);
    const refused = { ok: false, code: 'not_managed' };
    expect(await run('network.remove', { id: 'b'.repeat(64) })).toMatchObject(refused);
    expect(await run('volume.remove', { name: 'other-data' })).toMatchObject(refused);
    expect(await run('image.remove', { imageId: image.Id })).toMatchObject(refused);
    expect(
      await run(
        'container.create',
        spec(image.Id, { volumes: [{ name: 'other-data', path: '/data', readOnly: true }] }),
      ),
    ).toMatchObject(refused);
    expect(
      await run(
        'container.create',
        spec(image.Id, { network: { id: 'b'.repeat(64), aliases: [] } }),
      ),
    ).toMatchObject(refused);
    // Docker itself would have answered with the existing volume.
    expect(await run('volume.create', { name: 'other-data' })).toMatchObject({ code: 'conflict' });
    expect(await run('network.create', network('other-net'))).toMatchObject({ code: 'conflict' });
    expect(engine.requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it.each([
    ['an unknown field', { privileged: true }],
    ['a bind mount', { volumes: [{ name: '/etc', path: '/data', readOnly: true }] }],
    ['a system folder', { volumes: [{ name: 'data', path: '/proc/x', readOnly: true }] }],
    ['a path that climbs up', { volumes: [{ name: 'data', path: '/a/../etc', readOnly: true }] }],
    ['a port without an address', { ports: [{ containerPort: 1, protocol: 'tcp', hostPort: 1 }] }],
    ['an image by name', { imageId: 'alpine:latest' }],
    ['a name with a slash', { name: 'a/b' }],
    ['a label of the manager', { labels: { [LABELS.manager]: 'manager-2' } }],
    ['ports in the network of the host', { hostNetwork: true }],
  ])('refuses %s', async (_name, more) => {
    const input = spec(digestOf('x'), more);
    expect(await run('container.create', input)).toMatchObject({ ok: false, code: 'invalid' });
    expect(engine.requests).toEqual([]);
  });

  it('refuses IDs that are not complete', async () => {
    for (const id of ['lavalink-one', 'abc', `${'a'.repeat(64)}/../x`]) {
      expect(await run('container.start', { id })).toMatchObject({ code: 'invalid' });
    }
    expect(engine.requests).toEqual([]);
  });

  it('recognises a port that is taken', async () => {
    const { Id: id } = engine.addContainer('mine', ours, 'created');
    engine.startError = 'Bind for 127.0.0.1:2333 failed: port is already allocated';
    expect(await run('container.start', { id })).toMatchObject({ code: 'port_in_use' });
  });

  it('lists everything, and says what is managed', async () => {
    engine.addContainer('mine', { ...ours, [LABELS.instance]: 'instance-1' });
    engine.addContainer('theirs', {}, 'exited');
    engine.volumes.push({ Name: 'data', Labels: {} });
    expect(await outputOf(run('resources.list', {}))).toMatchObject({
      containers: [
        { name: 'mine', managed: true, instanceId: 'instance-1' },
        { name: 'theirs', managed: false, instanceId: null, state: 'exited' },
      ],
      networks: [{ name: 'bridge', managed: false, subnets: ['172.17.0.0/16'] }],
      volumes: [{ name: 'data', managed: false }],
    });
  });
});

describe('files and Lavalink', () => {
  const config = 'server:\n  port: 2333\nlavalink:\n  server:\n    password: secret-password\n';
  const create = async (more = {}) => {
    const { imageId } = await pull();
    return outputOf<{ id: string }>(run('container.create', spec(imageId, more)));
  };
  const write = { owner: { uid: 322, gid: 322 }, folders: ['/opt/Lavalink/plugins'] };
  const path = '/opt/Lavalink/application.yml';

  it('writes files before the first start, and asks Lavalink', async () => {
    const { id } = await create();
    const jar = Buffer.alloc(1500, 'x');
    offered.set('t'.repeat(32), jar);
    const sha256 = digestOf(jar.toString()).slice(7);
    const large = { path: '/opt/Lavalink/Lavalink.jar', ticket: 't'.repeat(32), sha256 };
    const files = [
      { path, content: config },
      { ...large, size: 1500 },
    ];
    await outputOf(run('container.write', { id, ...write, files }));
    const [container] = engine.containers;
    const owner = { uid: 322, gid: 322 };
    expect(container?.files.get(path)).toEqual({
      content: Buffer.from(config),
      mode: 0o640,
      ...owner,
    });
    expect(container?.files.get('/opt/Lavalink/plugins')).toMatchObject({ mode: 0o750, ...owner });
    expect(container?.files.get(large.path)?.content.equals(jar)).toBe(true);

    const check = { id, hostAddress: null, port: 2333, api: 'v4', password: 'wrong' } as const;
    expect(await outputOf(run('lavalink.check', check))).toMatchObject({ state: 'no-answer' });
    await outputOf(run('container.start', { id }));
    expect(await outputOf(run('lavalink.check', check))).toMatchObject({ state: 'unauthorised' });
    const password = 'secret-password';
    expect(await outputOf(run('lavalink.check', { ...check, password }))).toEqual({
      state: 'answers',
      version: '4.3.0',
      sources: ['soundcloud', 'http'],
      plugins: [],
      stats: {
        players: 3,
        playingPlayers: 2,
        uptimeMs: 61_000,
        memoryUsed: 100_000_000,
        memoryLimit: 600_000_000,
        cpuLoad: 0.05,
      },
    });
    expect(await outputOf(run('lavalink.check', { ...check, password, port: 2334 }))).toMatchObject(
      { state: 'refused' },
    );

    const again = await run('container.write', { id, ...write, files });
    expect(again).toMatchObject({ ok: false, code: 'conflict' });
    const stored = await readFile(join(folder, 'results.json'), 'utf8');
    expect(`${stored}${logs.join('')}`).not.toContain(password);
  });

  it('refuses a download that is not what it should be', async () => {
    const { id } = await create();
    offered.set('u'.repeat(32), Buffer.alloc(100, 'x'));
    const jar = { path: '/opt/Lavalink/Lavalink.jar', ticket: 'u'.repeat(32) };
    const right = digestOf('x'.repeat(100)).slice(7);
    for (const wrong of [
      { size: 100, sha256: digestOf('other').slice(7) },
      { size: 99, sha256: right },
      { size: 101, sha256: right },
    ]) {
      const files = [{ ...jar, ...wrong }];
      const result = await run('container.write', { id, ...write, files });
      expect(result).toMatchObject({ code: 'failed', message: expect.stringContaining('changed') });
    }
  });

  it.each(['/etc/passwd', '/opt/Lavalink/../../etc/passwd', '/opt/Lavalink'])(
    'never writes to %s',
    async (wrong) => {
      const { id } = await create();
      const files = [{ path: wrong, content: 'x' }];
      const result = await run('container.write', { id, ...write, files });
      expect(result).toMatchObject({ code: 'invalid' });
    },
  );

  it('runs a JAR file in an image that has only Java, and can use the host network', async () => {
    await create({ runJar: true, hostNetwork: true, ports: [] });
    const request = engine.requests.find((item) => item.path === '/containers/create');
    expect(request?.body).toMatchObject({
      User: '322:322',
      WorkingDir: '/opt/Lavalink',
      Entrypoint: ['java', '-jar', '/opt/Lavalink/Lavalink.jar'],
      HostConfig: { NetworkMode: 'host', PortBindings: {} },
    });
  });
});

describe('images', () => {
  it('asks the registry for the digest and architectures', async () => {
    const reference = `${LAVALINK}:4.3.0`;
    expect(await outputOf(run('image.resolve', { reference }))).toEqual({
      digest: digestOf(reference),
      architectures: ['amd64', 'arm64'],
    });
  });

  it('downloads by digest, and reports progress', async () => {
    await pull();
    const request = engine.requests.find((item) => item.path === '/images/create');
    expect(request?.query).toEqual({ fromImage: LAVALINK, tag: DIGEST });
    expect(progress).toEqual(['50']);
    await pull();
    expect(engine.countOf('POST', /images/)).toBe(1);
  });

  it('refuses an image for another processor', async () => {
    engine.architecture = 'arm64';
    const result = await run('image.pull', { reference: LAVALINK, digest: DIGEST });
    expect(result).toMatchObject({ code: 'failed', message: expect.stringContaining('arm64') });
  });

  it('notices an error that Docker sends after "200 OK"', async () => {
    const result = await run('image.pull', { reference: 'example/broken', digest: DIGEST });
    expect(result).toMatchObject({ code: 'failed', message: 'manifest unknown' });
  });

  it('can be cancelled, and gives up after its time', async () => {
    engine.holdDownloads = true;
    const pulling = { reference: LAVALINK, digest: DIGEST };
    const cancelled = run('image.pull', pulling, { operationId: 'slow' });
    await expect.poll(() => progress.length).toBe(1);
    runner.cancel('slow');
    expect(await cancelled).toMatchObject({ code: 'cancelled' });
    expect(await run('image.pull', pulling, { timeoutMs: 50 })).toMatchObject({ code: 'timeout' });
  });
});

describe('repeated commands', () => {
  it('gives the first result again, also after a restart', async () => {
    const create = { operationId: 'network-1' };
    const input = { name: 'lava', subnet: null, gateway: null, ipv6: false, outboundIpv4: null };
    const first = (await outputOf(run('network.create', input, create))) as { id: string };
    expect(await outputOf(run('network.create', input, create))).toEqual(first);
    const restarted = { ...create, on: newRunner() };
    expect(await outputOf(run('network.create', input, restarted))).toEqual(first);
    expect(engine.countOf('POST', /networks/)).toBe(1);
    expect(await run('network.remove', first, create)).toMatchObject({ code: 'invalid' });
  });

  it('finds what was created before a crash', async () => {
    const { imageId } = await pull();
    const operationId = 'create-2';
    const first = await outputOf(run('container.create', spec(imageId), { operationId }));
    // As if the agent stopped before it could save the result.
    await rm(join(folder, 'results.json'));
    const on = newRunner();
    const second = await outputOf(run('container.create', spec(imageId), { operationId, on }));
    expect(second).toEqual(first);
    expect(engine.containers).toHaveLength(1);
  });

  it('goes on without a connection, and does not start twice', async () => {
    engine.holdDownloads = true;
    const pulling = { reference: LAVALINK, digest: DIGEST };
    const options = { operationId: 'long' };
    void run('image.pull', pulling, options);
    await expect.poll(() => progress.length).toBe(1);
    runner.link = null;
    connect(runner);
    const result = run('image.pull', pulling, options);
    engine.holdDownloads = false;
    expect(await result).toMatchObject({ ok: true });
    expect(engine.countOf('POST', /images/)).toBe(1);
  });
});

describe('live test', () => {
  // The same steps run on a real engine with `pnpm remote agent` and in CI.
  it('works on the fake engine too, and leaves nothing behind', async () => {
    const lines: string[] = [];
    await runScenario({
      socketPath: engine.socketPath,
      dataFolder: folder,
      log: (line) => void lines.push(line),
      probe: false,
    });
    expect(lines.filter((line) => line.startsWith('WARNING'))).toEqual([]);
    expect(lines.at(-1)).toBe('PASS: removed everything again');
    expect([engine.containers, engine.volumes, engine.images]).toEqual([[], [], []]);
    expect(engine.networks.map((network) => network.Name)).toEqual(['bridge']);
    const created = engine.requests.filter((request) => request.path.endsWith('create'));
    for (const { path, body } of created) {
      if (path === '/images/create') continue;
      expect(body).toMatchObject({ Labels: { 'lavalink-manager.test': 'true' } });
    }
  });
});

describe('Docker itself', () => {
  it('uses the newest version that both sides know', async () => {
    expect((await docker.engine()).apiVersion).toBe('1.57');
    engine.version = { ...engine.version, Version: '25.0.3', ApiVersion: '1.44' };
    expect((await new Docker(engine.socketPath).engine()).apiVersion).toBe('1.44');
  });

  it.each([
    ['too old', { Version: '24.0.9', ApiVersion: '1.43' }, '25.0 or newer'],
    ['too new', { ApiVersion: '1.80', MinAPIVersion: '1.60' }, 'Update the agent'],
    ['for Windows containers', { Os: 'windows' }, 'Only Linux'],
  ])('explains an engine that is %s', async (_name, version, reason) => {
    engine.version = { ...engine.version, ...version };
    const report = await readReport(new Docker(engine.socketPath), folder, MANAGER);
    expect(report.docker).toMatchObject({
      state: 'unsupported',
      reason: expect.stringContaining(reason),
    });
    expect(await run('resources.list', {})).toMatchObject({ code: 'docker_unavailable' });
  });

  it('reports the host, also while Docker is stopped', async () => {
    engine.addContainer('theirs', {}, 'exited');
    const { Id: id } = engine.addContainer('mine', { ...ours, [LABELS.instance]: 'instance-1' });
    const report = await readReport(docker, folder, MANAGER);
    const mine = { id, name: 'mine', instanceId: 'instance-1', state: 'running' };
    expect(report.containers).toEqual([mine]);
    expect(hostReportSchema.parse(report)).toEqual(report);
    expect(report).toMatchObject({
      hostname: 'fake-host',
      os: 'Debian GNU/Linux 13 (trixie)',
      architecture: 'amd64',
      docker: { state: 'ready', version: '29.10.2', runningContainers: 1, rootless: false },
    });
    expect(report.memoryTotal).toBeGreaterThan(0);
    expect(report.storageTotal).toBeGreaterThan(0);

    await engine.stop();
    const without = await readReport(docker, folder, MANAGER);
    expect(without.docker.state).toBe('unavailable');
    expect(without.os).toBeNull();
    expect(without.memoryTotal).toBe(report.memoryTotal);
  });
});
