import { isDeepStrictEqual } from 'node:util';

import { type Db, flag, newId, type Row } from '@lavalink-manager/db';
import { createServerConfig } from '@lavalink-manager/lavalink';
import {
  heapOf,
  type InstanceAction,
  type InstanceStatus,
  type Job,
  type OperationInput,
  type OperationName,
  type OperationOutput,
  SERVER_FOLDER,
} from '@lavalink-manager/shared';
import type { Logger } from 'pino';
import { z } from 'zod';

import { ApiError, conflict } from '../errors.js';
import { AgentError, type Agents } from './agents.js';
import type { Artifacts } from './artifacts.js';
import type { Catalogue } from './catalogue.js';
import type { HostNetworks } from './host-networks.js';
import type { Hosts } from './hosts.js';
import {
  fitsHost,
  instanceResource,
  type Instances,
  portOf,
  randomSuffix,
  type RunSource,
  slug,
  type Snapshot,
} from './instances.js';
import { JobCancelled, type JobContext, type Jobs, PermanentJobError } from './jobs.js';
import type { Tickets } from './tickets.js';
import type { Versions } from './versions.js';

export interface LifecycleTimings {
  readonly pollMs: number;
  /** How long Lavalink may take until it answers. */
  readonly startMs: number;
  /** How long to try when the agent cannot reach the network of the container at all. */
  readonly unreachableMs: number;
}
const defaultTimings: LifecycleTimings = {
  pollMs: 2000,
  startMs: 180_000,
  unreachableMs: 30_000,
};

const MINUTE = 60_000;
/** Enough to wait about ten minutes for a host that is away. */
const ATTEMPTS = 8;
/** Images with only Java, for servers that are just a file. By major version. */
const JAVA_IMAGE = 'docker.io/library/eclipse-temurin';
const JAVA_VERSIONS = [17, 21, 25];
/** The agent starts such servers as this user. */
const JAR_OWNER = { uid: 322, gid: 322 };

const payloadSchema = z.object({ instanceId: z.string() });
const deletePayloadSchema = payloadSchema.extend({ storage: z.boolean() });

type Deployment = Row<'deployments'>;
interface CallOptions {
  /** Name of the step, for operations that must not happen twice in this job. */
  readonly once?: string;
  /** The same in every job, when it is always about the same thing. */
  readonly operationId?: string;
  readonly timeoutMs?: number;
  readonly onProgress?: (percent: number, message: string) => void;
  /** Also when the job was cancelled, to undo its work. */
  readonly always?: boolean;
}
type Call = <N extends OperationName>(
  operation: N,
  input: OperationInput<N>,
  options?: CallOptions,
) => Promise<OperationOutput<N>>;

/** The host or the connection is away. Nothing is wrong with the instance, so try again later. */
const isTemporary = (error: unknown) =>
  error instanceof AgentError &&
  ['host_offline', 'docker_unavailable', 'cancelled'].includes(error.code);
const hasCode = (error: unknown, ...codes: string[]) =>
  error instanceof ApiError && codes.includes(error.code);
const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isCancelled = (signal: AbortSignal) =>
  signal.aborted && signal.reason instanceof JobCancelled;

/** Everything that happens to the containers of instances. Each action is a job. */
export class Lifecycle {
  readonly #timings: LifecycleTimings;

  constructor(
    private readonly db: Db,
    private readonly jobs: Jobs,
    private readonly agents: Agents,
    private readonly hosts: Hosts,
    private readonly instances: Instances,
    private readonly networks: HostNetworks,
    private readonly versions: Versions,
    private readonly catalogue: Catalogue,
    private readonly artifacts: Artifacts,
    private readonly tickets: Tickets,
    private readonly logger: Logger,
    timings: Partial<LifecycleTimings> = {},
  ) {
    this.#timings = { ...defaultTimings, ...timings };
    const actions: Record<InstanceAction, (context: JobContext, id: string) => Promise<void>> = {
      start: (context, id) => this.#start(context, id, 'container.start'),
      restart: (context, id) => this.#start(context, id, 'container.restart'),
      apply: (context, id) => this.#start(context, id, 'container.start'),
      stop: (context, id) => this.#stop(context, id),
      kill: (context, id) => this.#kill(context, id),
      recreate: (context, id) => this.#deploy(context, id, false),
      rebuild: (context, id) => this.#deploy(context, id, true),
    };
    for (const [action, run] of Object.entries(actions)) {
      jobs.define({
        type: `instance.${action}`,
        payload: payloadSchema,
        maxAttempts: ATTEMPTS,
        run: (context, { instanceId }) => this.#guard(context, () => run(context, instanceId)),
      });
    }
    jobs.define({
      type: 'instance.delete',
      payload: deletePayloadSchema,
      maxAttempts: ATTEMPTS,
      run: (context, { instanceId, storage }) =>
        this.#guard(context, () => this.#delete(context, instanceId, storage)),
    });
  }

  async enqueue(id: string, action: InstanceAction): Promise<Job> {
    await this.instances.assertIdle(id);
    const payload = { instanceId: id };
    return this.jobs.enqueue(`instance.${action}`, payload, { resource: instanceResource(id) });
  }

  async enqueueDelete(id: string, storage: boolean): Promise<Job> {
    await this.instances.assertIdle(id);
    const payload = { instanceId: id, storage };
    return this.jobs.enqueue('instance.delete', payload, { resource: instanceResource(id) });
  }

  /** Asks Lavalink itself, right now. */
  async status(id: string): Promise<InstanceStatus> {
    const instance = await this.instances.get(id);
    const active = await this.#active(id);
    if (instance.state !== 'running' || !active?.container_id) {
      throw conflict('not_running', 'This instance does not run');
    }
    const used = JSON.parse(active.settings) as Snapshot;
    return this.agents.run(
      instance.host.id,
      'lavalink.check',
      await this.#checkInput(active, active.container_id, used),
      { timeoutMs: 15_000 },
    );
  }

  async #checkInput(
    { run, instance_id: instanceId }: Deployment,
    id: string,
    used: Snapshot,
  ): Promise<OperationInput<'lavalink.check'>> {
    const isOnHost = used.settings.network.mode === 'host';
    return {
      id,
      hostAddress: isOnHost ? (used.bindings[0]?.address ?? null) : null,
      port: portOf(used),
      api: (JSON.parse(run) as RunSource).server,
      password: await this.instances.readPassword(instanceId),
    };
  }

  /** Only a host that is away is worth another try. Everything else needs a person. */
  async #guard(context: JobContext, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      if (context.signal.aborted || isTemporary(error)) throw error;
      if (error instanceof PermanentJobError) throw error;
      if (!(error instanceof ApiError)) {
        this.logger.error({ err: error, jobId: context.jobId }, 'Instance job failed');
      }
      throw new PermanentJobError(textOf(error), { cause: error });
    }
  }

  #caller({ jobId, signal }: JobContext, hostId: string): Call {
    // When the manager stops, the agent goes on. Its answer is fetched after the restart.
    const cancelled = new AbortController();
    const onAbort = () => {
      if (isCancelled(signal)) cancelled.abort();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    return (operation, input, { once, always = false, ...options } = {}) => {
      if (!always) signal.throwIfAborted();
      return this.agents.run(hostId, operation, input, {
        ...options,
        ...(once === undefined ? {} : { operationId: `${jobId}-${once}` }),
        ...(always ? {} : { signal: cancelled.signal }),
      });
    };
  }

  // Simple actions -------------------------------------------------------------------------------

  async #active(id: string): Promise<Deployment | null> {
    const row = await this.db
      .selectFrom('instances')
      .innerJoin('deployments', 'deployments.id', 'instances.deployment_id')
      .selectAll('deployments')
      .where('instances.id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  /** Null if there is no container. */
  async #inspect(call: Call, deployment: Deployment | null) {
    if (!deployment?.container_id) return null;
    try {
      return await call('container.inspect', { id: deployment.container_id });
    } catch (error) {
      if (hasCode(error, 'not_found')) return null;
      throw error;
    }
  }

  async #setShouldRun(id: string, shouldRun: boolean): Promise<void> {
    await this.db
      .updateTable('instances')
      .set({ should_run: flag(shouldRun) })
      .where('id', '=', id)
      .execute();
  }

  /** Uses the existing container if it is still the right one. Otherwise makes a new one. */
  async #start(
    context: JobContext,
    id: string,
    operation: 'container.start' | 'container.restart',
  ): Promise<void> {
    const instance = await this.instances.get(id);
    const call = this.#caller(context, instance.host.id);
    const active = await this.#active(id);
    // Decided once, because this job itself changes the answer.
    const needsContainer = await context.step(
      'needs-container',
      async () => instance.pending.length > 0 || (await this.#inspect(call, active)) === null,
    );
    if (needsContainer) {
      await this.#deploy(context, id, false);
      return;
    }
    const before = await this.#inspect(call, active);
    if (!active || !before) throw new PermanentJobError('Its container is gone');
    const used = JSON.parse(active.settings) as Snapshot;

    await context.progress(20, 'Starting');
    await this.#setShouldRun(id, true);
    if (operation === 'container.restart') {
      const timeoutSeconds = used.settings.stopTimeoutSeconds;
      await call(
        operation,
        { id: before.id, timeoutSeconds },
        { once: 'restart', timeoutMs: (timeoutSeconds + 60) * 1000 },
      );
    } else if (before.state !== 'running') {
      await call(operation, { id: before.id }, { timeoutMs: MINUTE });
    }
    const verified = await this.#waitUntilReady(context, call, active, used);
    await this.db
      .updateTable('deployments')
      .set({ verified: flag(verified) })
      .where('id', '=', active.id)
      .execute();
    await call('host.report', {});
  }

  async #stop(context: JobContext, id: string): Promise<void> {
    const { host_id: hostId } = await this.instances.row(id);
    const call = this.#caller(context, hostId);
    await this.#setShouldRun(id, false);
    await context.progress(30, 'Stopping');
    const active = await this.#active(id);
    if (active?.container_id) {
      const { settings } = JSON.parse(active.settings) as Snapshot;
      await this.#halt(call, active.container_id, settings.stopTimeoutSeconds);
    }
    await call('host.report', {});
  }

  async #kill(context: JobContext, id: string): Promise<void> {
    const { host_id: hostId } = await this.instances.row(id);
    const call = this.#caller(context, hostId);
    await this.#setShouldRun(id, false);
    const container = await this.#inspect(call, await this.#active(id));
    if (container?.state === 'running') {
      try {
        await call('container.kill', { id: container.id });
      } catch (error) {
        // It stopped by itself in the meantime.
        if (!hasCode(error, 'conflict', 'not_found')) throw error;
      }
    }
    // Also ends the wait of a container that Docker is about to start again.
    if (container) await this.#halt(call, container.id, 1);
    await call('host.report', {});
  }

  async #halt(call: Call, id: string, timeoutSeconds: number, always = false): Promise<void> {
    try {
      await call(
        'container.stop',
        { id, timeoutSeconds },
        { timeoutMs: (timeoutSeconds + 60) * 1000, always },
      );
    } catch (error) {
      if (!hasCode(error, 'not_found')) throw error;
    }
  }

  async #discard(call: Call, id: string, always = false): Promise<void> {
    await this.#halt(call, id, 10, always);
    await call('container.remove', { id }, { always });
  }

  async #delete(context: JobContext, id: string, storage: boolean): Promise<void> {
    const { host_id: hostId } = await this.instances.row(id);
    const call = this.#caller(context, hostId);
    await this.#setShouldRun(id, false);
    await context.progress(10, 'Removing the container');
    const { containers } = await call('resources.list', {});
    for (const container of containers) {
      if (container.managed && container.instanceId === id) await this.#discard(call, container.id);
    }
    if (storage) {
      await context.progress(60, 'Deleting the storage');
      const volumes = await this.db
        .selectFrom('instance_volumes')
        .select('name')
        .where('instance_id', '=', id)
        .execute();
      for (const { name } of volumes) await call('volume.remove', { name });
    }
    await call('host.report', {});
    context.signal.throwIfAborted();
    await this.instances.delete(id);
  }

  // A new container ------------------------------------------------------------------------------

  /**
   * Makes a new container next to the old one, and removes the old one only when the new one works.
   * If it does not, everything is put back as it was.
   */
  async #deploy(context: JobContext, id: string, refresh: boolean): Promise<void> {
    const { jobId, signal, progress } = context;
    const { host_id: hostId } = await this.instances.row(id);
    const call = this.#caller(context, hostId);
    let own = await this.#deploymentOf(jobId);
    if (own?.state === 'failed' || own?.state === 'replaced') {
      throw new PermanentJobError(
        'This attempt is over and was undone. Choose the action again on the page of the instance.',
      );
    }

    if (own?.state !== 'active') {
      await progress(2, 'Preparing');
      await this.#tidy(call, id, jobId);
      own ??= await this.#plan(context, call, id, hostId, refresh);
      const old = await this.#active(id);
      try {
        await this.#replace(context, call, hostId, own, old);
      } catch (error) {
        // Left as it is when the job goes on later.
        const goesOn = signal.aborted || isTemporary(error);
        if (goesOn && !isCancelled(signal)) throw error;
        await this.#undo(call, own, old);
        throw error;
      }
    }
    await progress(95, 'Cleaning up');
    await this.#tidy(call, id, jobId);
    await call('host.report', {});
  }

  async #deploymentOf(jobId: string): Promise<Deployment | null> {
    const row = await this.db
      .selectFrom('deployments')
      .selectAll()
      .where('job_id', '=', jobId)
      .executeTakeFirst();
    return row ?? null;
  }

  /** Removes containers that were replaced, or that an interrupted job left behind. */
  async #tidy(call: Call, id: string, jobId: string): Promise<void> {
    const old = await this.db
      .selectFrom('deployments')
      .select('container_name')
      .where('instance_id', '=', id)
      .where('state', '!=', 'active')
      .where('job_id', '!=', jobId)
      .execute();
    if (old.length === 0) return;
    const { containers } = await call('resources.list', {});
    for (const container of containers) {
      const isOld = old.some((item) => item.container_name === container.name);
      if (isOld && container.managed && container.instanceId === id) {
        await this.#discard(call, container.id);
      }
    }
    await this.db
      .updateTable('deployments')
      .set({ state: 'failed' })
      .where('instance_id', '=', id)
      .where('state', '=', 'preparing')
      .where('job_id', '!=', jobId)
      .execute();
  }

  /** Decides what to run, and checks all that can be checked without touching anything. */
  async #plan(
    context: JobContext,
    call: Call,
    id: string,
    hostId: string,
    refresh: boolean,
  ): Promise<Deployment> {
    await call('host.report', {});
    const host = await this.hosts.get(hostId);
    const { name } = await this.instances.row(id);
    const wanted = await this.instances.snapshot(id);
    const bindings = await this.instances.bindings(id);
    const { network } = wanted.settings;
    const ports = await this.networks.plan(this.db, host, id, bindings, wanted.settings);
    const problems = [
      ...ports.problems,
      ...(await this.networks.networkProblems(this.db, hostId, id, network)),
    ];
    if (problems.length > 0) throw new PermanentJobError(problems.join(' '));

    const { run, version, channel } =
      (refresh ? null : await this.#sameAsNow(await this.#active(id), wanted)) ??
      (await this.#choose(context, call, wanted, host.report?.architecture ?? null));
    const row: Deployment = {
      id: newId(),
      instance_id: id,
      job_id: context.jobId,
      state: 'preparing',
      container_name: `lavalink-${slug(name)}-${randomSuffix().slice(-6)}`,
      container_id: null,
      release_version: version,
      release_channel: channel,
      run: JSON.stringify(run),
      settings: JSON.stringify(wanted),
      verified: 0,
      created_at: Date.now(),
    };
    await this.db.insertInto('deployments').values(row).execute();
    return row;
  }

  /** Changed settings alone must not bring another version along. */
  async #sameAsNow(active: Deployment | null, wanted: Snapshot) {
    if (!active) return null;
    const part = ({ software }: Snapshot) => [
      software.distributionId,
      software.variant,
      software.version,
    ];
    const used = JSON.parse(active.settings) as Snapshot;
    if (!isDeepStrictEqual(part(used), part(wanted))) return null;
    const run = JSON.parse(active.run) as RunSource;
    if (run.jar && !(await this.artifacts.find(run.jar.sha256))) return null;
    return { run, version: active.release_version, channel: active.release_channel };
  }

  async #choose(
    context: JobContext,
    call: Call,
    { software }: Snapshot,
    architecture: string | null,
  ): Promise<{ run: RunSource; version: string; channel: Deployment['release_channel'] }> {
    const { release, image, problems } = await this.versions.resolve(software);
    if (problems.length > 0 || !release) throw new PermanentJobError(problems.join(' '));
    const { version, channel, server } = release;
    const assertFits = (architectures: readonly string[]) => {
      if (architecture === null || architectures.length === 0) return;
      if (fitsHost(architectures, architecture)) return;
      throw new PermanentJobError(
        `This image is for ${architectures.join(', ')}, but the host has ${architecture}`,
      );
    };
    if (image) {
      assertFits(image.architectures);
      const adapter = await this.catalogue.adapter(software.distributionId);
      const variant = adapter.imageVariants.find((item) => item.id === image.variant);
      const { uid = null, gid = null } = variant ?? {};
      const owner = uid === null || gid === null ? null : { uid, gid };
      const [reference = ''] = image.reference.split('@');
      const run = { image: reference, digest: image.digest, owner, server, jar: null };
      return { run, version, channel };
    }

    const file = release.files.find(({ name }) => name === 'Lavalink.jar') ?? release.files[0];
    if (!file) throw new PermanentJobError('This version has no file to run');
    await context.progress(5, `Getting ${file.name}`);
    const jar = await this.artifacts.obtain(release.id, file.name, context.signal);
    const needed = Math.max(release.minimumJava ?? 0, jar.java ?? 0);
    const java = JAVA_VERSIONS.find((item) => item >= needed);
    if (java === undefined) {
      throw new PermanentJobError(
        `${file.name} needs Java ${needed}, and the manager knows no image with it`,
      );
    }
    const reference = `${JAVA_IMAGE}:${java}-jre`;
    const base = await call('image.resolve', { reference }, { timeoutMs: MINUTE });
    assertFits(base.architectures);
    const run: RunSource = {
      image: reference,
      digest: base.digest,
      owner: JAR_OWNER,
      server,
      jar: { name: file.name, sha256: jar.sha256, size: jar.size },
    };
    return { run, version, channel };
  }

  async #replace(
    context: JobContext,
    call: Call,
    hostId: string,
    own: Deployment,
    old: Deployment | null,
  ): Promise<void> {
    const { progress, step } = context;
    const wanted = JSON.parse(own.settings) as Snapshot;
    const run = JSON.parse(own.run) as RunSource;

    await progress(10, 'Downloading the image');
    const onProgress = (percent: number, message: string) => {
      progress(10 + percent * 0.4, message).catch(() => undefined);
    };
    // Asked again after an interruption, because it costs nothing if the image is there.
    const { imageId } = await call(
      'image.pull',
      { reference: run.image, digest: run.digest },
      { timeoutMs: 30 * MINUTE, onProgress },
    );

    await progress(55, 'Creating the container');
    const containerId = await this.#create(call, hostId, own, imageId, run, wanted);
    await this.db
      .updateTable('deployments')
      .set({ container_id: containerId })
      .where('id', '=', own.id)
      .execute();
    await this.#write(call, hostId, own.instance_id, containerId, run, wanted);

    const wasRunning = await step('was-running', async () => {
      const container = await this.#inspect(call, old);
      return container?.state === 'running' || container?.state === 'restarting';
    });
    if (old?.container_id && wasRunning) {
      await progress(70, 'Stopping the old container');
      const used = JSON.parse(old.settings) as Snapshot;
      await this.#halt(call, old.container_id, used.settings.stopTimeoutSeconds);
    }
    await progress(75, 'Starting');
    await call('container.start', { id: containerId }, { once: 'start', timeoutMs: MINUTE });
    const started = { ...own, container_id: containerId };
    const verified = await this.#waitUntilReady(context, call, started, wanted, 0);

    context.signal.throwIfAborted();
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('deployments')
        .set({ state: 'replaced' })
        .where('instance_id', '=', own.instance_id)
        .where('state', '=', 'active')
        .execute();
      await trx
        .updateTable('deployments')
        .set({ state: 'active', verified: flag(verified) })
        .where('id', '=', own.id)
        .execute();
      await trx
        .updateTable('instances')
        .set({ deployment_id: own.id, should_run: 1 })
        .where('id', '=', own.instance_id)
        .execute();
    });
  }

  async #create(
    call: Call,
    hostId: string,
    { instance_id: instanceId, container_name: name }: Deployment,
    imageId: string,
    { jar }: RunSource,
    { settings, bindings }: Snapshot,
  ): Promise<string> {
    const stored = await this.db
      .selectFrom('instance_volumes')
      .select(['name', 'path'])
      .where('instance_id', '=', instanceId)
      .orderBy('path')
      .execute();
    const volumes = stored.filter(({ path }) => settings.storage.includes(path));
    for (const volume of volumes) {
      // With this ID the agent recognises the volume of this instance, and refuses any other.
      const operationId = `volume-${volume.name}`;
      await call('volume.create', { name: volume.name }, { operationId });
    }

    const { network } = settings;
    const onHost = network.mode === 'host';
    let custom: OperationInput<'container.create'>['network'] = null;
    if (network.mode === 'custom' && network.networkId !== null) {
      const row = await this.networks.network(hostId, network.networkId);
      if (row.docker_id === null) {
        throw new PermanentJobError(`The network ${row.name} is not ready yet. Try again.`);
      }
      custom = {
        id: row.docker_id,
        ...(network.ipv4 === null ? {} : { ipv4: network.ipv4 }),
        ...(network.ipv6 === null ? {} : { ipv6: network.ipv6 }),
        aliases: network.aliases,
      };
    }
    const toRecord = (items: readonly { name: string; value: string }[]) =>
      Object.fromEntries(items.map((item) => [item.name, item.value]));
    const { id } = await call(
      'container.create',
      {
        name,
        imageId,
        instanceId,
        labels: toRecord(settings.labels),
        env: {
          ...toRecord(settings.env),
          JAVA_TOOL_OPTIONS: [`-Xmx${heapOf(settings)}m`, ...settings.jvmOptions].join(' '),
        },
        ports: onHost
          ? []
          : bindings.map(({ address, port, containerPort, protocol }) => ({
              hostAddress: address,
              hostPort: port,
              containerPort,
              protocol,
            })),
        network: custom,
        hostNetwork: onHost,
        dns: network.dns,
        runJar: jar !== null,
        volumes: volumes.map((volume) => ({ ...volume, readOnly: false })),
        memoryBytes: settings.memoryMb * 1024 * 1024,
        cpus: settings.cpus,
        maxProcesses: settings.maxProcesses,
        restart: settings.restart,
        stopTimeoutSeconds: settings.stopTimeoutSeconds,
      },
      { once: 'create', timeoutMs: MINUTE },
    );
    return id;
  }

  /** The config and the JAR file go into the container before it starts. */
  async #write(
    call: Call,
    hostId: string,
    instanceId: string,
    containerId: string,
    { owner, jar }: RunSource,
    wanted: Snapshot,
  ): Promise<void> {
    const { settings, bindings } = wanted;
    const { network, proxy } = settings;
    let address = '0.0.0.0';
    if (network.mode === 'host') address = bindings[0]?.address ?? '127.0.0.1';
    else if (network.mode === 'custom' && network.networkId !== null) {
      const row = await this.networks.network(hostId, network.networkId);
      // Java then accepts IPv4 connections as well.
      if (row.ipv6 === 1) address = '::';
    }
    const content = createServerConfig({
      port: portOf(wanted),
      address,
      password: await this.instances.readPassword(instanceId),
      proxy: proxy && { ...proxy, password: await this.instances.readProxyPassword(instanceId) },
    });
    const files: OperationInput<'container.write'>['files'] = [
      { path: `${SERVER_FOLDER}/application.yml`, content },
    ];
    const ticket = jar && this.tickets.create(jar.sha256);
    if (jar && ticket) {
      const { sha256, size } = jar;
      files.push({ path: `${SERVER_FOLDER}/Lavalink.jar`, ticket, sha256, size });
    }
    try {
      await call(
        'container.write',
        { id: containerId, owner, folders: settings.storage, files },
        { once: 'write', timeoutMs: 30 * MINUTE },
      );
    } finally {
      if (ticket) this.tickets.drop(ticket);
    }
  }

  /**
   * Waits until Lavalink answers. Returns false if the container runs but the agent has no way to
   * reach it, so that nobody can say whether it works.
   */
  async #waitUntilReady(
    { signal, progress }: JobContext,
    call: Call,
    deployment: Deployment,
    used: Snapshot,
    /** How often Docker had started it again before. Null: take the number of this moment. */
    restartsBefore: number | null = null,
  ): Promise<boolean> {
    const { container_id: id } = deployment;
    if (id === null) throw new PermanentJobError('Its container is gone');
    const input = await this.#checkInput(deployment, id, used);
    const startedAt = Date.now();
    let restarts = restartsBefore;
    let reachable = false;
    await progress(80, 'Waiting for Lavalink');
    for (;;) {
      const container = await call('container.inspect', { id });
      restarts ??= container.restartCount;
      if (container.state !== 'running' || container.restartCount > restarts) {
        throw new PermanentJobError(
          container.outOfMemory
            ? `Lavalink needed more than its ${used.settings.memoryMb} MB of memory and was stopped`
            : `Lavalink stopped right after the start, with exit code ${container.exitCode}`,
        );
      }
      const { state } = await call('lavalink.check', input);
      if (state === 'answers') return true;
      if (state === 'unauthorised') {
        throw new PermanentJobError(
          'Lavalink does not accept its own password. An environment variable may replace it.',
        );
      }
      if (state === 'refused') reachable = true;
      const waited = Date.now() - startedAt;
      if (!reachable && waited > this.#timings.unreachableMs) return false;
      if (waited > this.#timings.startMs) {
        const seconds = Math.round(this.#timings.startMs / 1000);
        throw new PermanentJobError(`Lavalink did not answer within ${seconds} seconds`);
      }
      await pause(this.#timings.pollMs, signal);
    }
  }

  /** Puts everything back. Also runs after the job was cancelled. */
  async #undo(call: Call, own: Deployment, old: Deployment | null): Promise<void> {
    const row = await this.#deploymentOf(own.job_id);
    if (row?.container_id) await this.#discard(call, row.container_id, true);
    const stopped = await this.db
      .selectFrom('job_steps')
      .select('result')
      .where('job_id', '=', own.job_id)
      .where('name', '=', 'was-running')
      .executeTakeFirst();
    if (old?.container_id && stopped?.result === 'true') {
      try {
        await call('container.start', { id: old.container_id }, { always: true });
      } catch (error) {
        if (isTemporary(error)) throw error;
        this.logger.error({ err: error }, 'Could not start the old container again');
      }
    }
    await this.db
      .updateTable('deployments')
      .set({ state: 'failed' })
      .where('id', '=', own.id)
      .execute();
    await call('host.report', {}, { always: true });
  }
}

/** Ends early, with the reason of the signal. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}
