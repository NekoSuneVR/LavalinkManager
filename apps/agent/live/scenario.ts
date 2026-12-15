import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { createLogger, Redactor } from '@lavalink-manager/crypto';
import {
  hostReportSchema,
  type OperationInput,
  type OperationName,
  type OperationOutput,
  operations,
  type OperationResult,
} from '@lavalink-manager/shared';

import { Docker } from '../src/docker.js';
import { createdSchema } from '../src/docker-answers.js';
import { readReport } from '../src/report.js';
import { Runner } from '../src/runner.js';

/** So that `pnpm remote clean` finds everything, even after a crash. */
const TEST_LABELS = { 'lavalink-manager.test': 'true' };
const REFERENCE = 'ghcr.io/lavalink-devs/lavalink:4.3.0';
const DIGEST = 'sha256:8fa81eeb4d7599536a4dfc2a4f1faab1b963280f63ae8c96805bc48672a85a8d';
const PORT = 23_331;

export interface ScenarioOptions {
  readonly socketPath: string;
  readonly dataFolder: string;
  readonly log: (line: string) => void;
  /** Waits until Lavalink answers. Off for the fake engine, which starts nothing. */
  readonly probe: boolean;
}

/**
 * Uses the real operations of the agent on a Docker Engine, and removes what it made. Throws at the
 * first thing that is not as expected.
 */
export async function runScenario(options: ScenarioOptions): Promise<void> {
  const { socketPath, dataFolder, log, probe } = options;
  const docker = new Docker(socketPath);
  const logger = createLogger('silent', new Redactor());
  const name = `lm-test-${randomUUID().slice(0, 8)}`;
  const noDownloads = () => Promise.reject(new Error('This test offers no files'));
  const runner = new Runner(docker, name, dataFolder, logger, noDownloads, TEST_LABELS);
  let counter = 0;

  const attempt = (operation: OperationName, input: unknown): Promise<OperationResult> =>
    new Promise((resolve, reject) => {
      runner.link = {
        result: (_id, result) => {
          resolve(result);
        },
        progress: (_id, _percent, message) => {
          log(`      ${message}`);
        },
        sendReport: () => Promise.resolve(),
      };
      const operationId = `${name}-${(counter += 1)}`;
      runner.handle({ operationId, operation, input, timeoutMs: 600_000 }).catch(reject);
    });
  const run = async <N extends OperationName>(
    operation: N,
    input: OperationInput<N>,
  ): Promise<OperationOutput<N>> => {
    const result = await attempt(operation, input);
    if (!result.ok) throw new Error(`${operation}: ${result.code}, ${result.message}`);
    return operations[operation].output.parse(result.output) as OperationOutput<N>;
  };
  const expectCode = async (code: string, operation: OperationName, input: unknown) => {
    const result = await attempt(operation, input);
    const actual = result.ok ? 'success' : result.code;
    if (actual !== code) throw new Error(`${operation}: expected ${code}, got ${actual}`);
  };
  const pass = (text: string) => {
    log(`PASS: ${text}`);
  };

  /** Run backwards at the end, whatever happened. */
  const cleanUps: (() => Promise<unknown>)[] = [];
  try {
    const report = hostReportSchema.parse(await readReport(docker, dataFolder, name));
    if (report.docker.state !== 'ready') throw new Error(report.docker.reason);
    const ports = report.usedPorts === null ? 'unavailable' : String(report.usedPorts.length);
    pass(`host report: Docker ${report.docker.version}, API ${report.docker.apiVersion}`);
    log(`      ${report.os ?? '?'}, ${report.architecture}, ports in use: ${ports}`);

    const resolved = await run('image.resolve', { reference: REFERENCE });
    if (!resolved.architectures.includes(report.architecture)) {
      throw new Error(`The image does not support ${report.architecture}`);
    }
    pass('asked the registry for the image');
    const { imageId } = await run('image.pull', { reference: REFERENCE, digest: DIGEST });
    pass('downloaded the image by digest');
    // Refused if the image was here before, which is right: it then belongs to someone else.
    cleanUps.push(() => attempt('image.remove', { imageId }));

    const { Id: foreign } = await docker.post(createdSchema, '/containers/create', {
      query: { name: `${name}-foreign` },
      body: { Image: imageId, Labels: TEST_LABELS },
    });
    cleanUps.push(() => docker.run('DELETE', `/containers/${foreign}`));
    for (const operation of ['container.start', 'container.kill', 'container.remove'] as const) {
      await expectCode('not_managed', operation, { id: foreign });
    }
    pass('refused to touch a container without our labels');

    const network = await run('network.create', {
      name,
      subnet: null,
      gateway: null,
      ipv6: false,
      outboundIpv4: null,
    });
    cleanUps.push(() => run('network.remove', { id: network.id }));
    await run('volume.create', { name });
    cleanUps.push(() => run('volume.remove', { name }));
    pass('created a network and a volume');

    const password = randomUUID();
    const { id } = await run('container.create', {
      name,
      imageId,
      instanceId: name,
      labels: { 'example.com/purpose': 'test' },
      env: { JAVA_TOOL_OPTIONS: '-Xmx512m' },
      hostNetwork: false,
      dns: [],
      runJar: false,
      ports: [{ containerPort: 2333, protocol: 'tcp', hostAddress: '127.0.0.1', hostPort: PORT }],
      network: { id: network.id, aliases: ['lavalink'] },
      volumes: [{ name, path: '/opt/Lavalink/test-data', readOnly: false }],
      memoryBytes: 1024 ** 3,
      cpus: 1,
      maxProcesses: 512,
      restart: 'no',
      stopTimeoutSeconds: 20,
    });
    cleanUps.push(async () => {
      await attempt('container.kill', { id });
      await run('container.remove', { id });
    });
    // The user and folder of the official Ubuntu image.
    const config = `server:\n  port: 2333\n  address: 0.0.0.0\nlavalink:\n  server:\n    password: ${password}\n`;
    await run('container.write', {
      id,
      owner: { uid: 322, gid: 322 },
      folders: ['/opt/Lavalink/test-data'],
      files: [{ path: '/opt/Lavalink/application.yml', content: config }],
    });
    pass('wrote the configuration into the container');
    await run('container.start', { id });
    await run('container.start', { id });
    const { state } = await run('container.inspect', { id });
    if (state !== 'running') throw new Error(`The container is ${state}`);
    pass('created and started a container');
    if (probe) {
      await waitForLavalink(password);
      pass('Lavalink answers with the password from the file, with all privileges dropped');
    }
    const check = { id, hostAddress: null, port: 2333, api: 'v4' } as const;
    const status = await run('lavalink.check', { ...check, password });
    if (status.state !== 'answers' || !status.version || !status.stats) {
      throw new Error(`The agent could not ask Lavalink how it is doing: ${status.state}`);
    }
    const wrong = await run('lavalink.check', { ...check, password: 'wrong' });
    if (wrong.state !== 'unauthorised') throw new Error('Lavalink accepted a wrong password');
    pass(`asked Lavalink ${status.version} about itself`);

    const { containers } = await run('resources.list', {});
    const managed = containers.filter((container) => container.managed);
    if (managed.length !== 1 || managed[0]?.id !== id) {
      throw new Error('The list of managed containers is wrong');
    }
    pass('listed exactly one managed container');
    if (report.usedPorts !== null) {
      const wanted = { address: '0.0.0.0', port: PORT, protocol: 'tcp' } as const;
      const check = await run('port.check', wanted);
      if (check.available || check.container !== name) {
        throw new Error('The port was not found to be in use');
      }
      pass('found the port in use');
    }
    await expectCode('conflict', 'container.remove', { id });
    await run('container.restart', { id, timeoutSeconds: 20 });
    await run('container.stop', { id, timeoutSeconds: 20 });
    pass('restarted and stopped the container');
  } finally {
    for (const cleanUp of cleanUps.reverse()) {
      await cleanUp().catch((error: unknown) => {
        log(`WARNING: could not clean up: ${error instanceof Error ? error.message : 'unknown'}`);
      });
    }
  }
  const left = (await run('resources.list', {})).containers.filter((item) => item.managed);
  if (left.length > 0) throw new Error('A container was left behind');
  pass('removed everything again');
}

async function waitForLavalink(password: string): Promise<void> {
  for (let attempts = 0; attempts < 60; attempts += 1) {
    const response = await fetch(`http://127.0.0.1:${PORT}/version`, {
      headers: { authorization: password },
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (response?.ok) return;
    await delay(2000);
  }
  throw new Error('Lavalink did not answer within two minutes');
}
