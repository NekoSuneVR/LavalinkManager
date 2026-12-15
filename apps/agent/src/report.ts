import { statfs } from 'node:fs/promises';
import os from 'node:os';

import { type HostAddress, type HostReport, LABELS } from '@lavalink-manager/shared';

import { type Docker, UnsupportedEngine } from './docker.js';
import { containerListSchema, infoSchema, nameOf } from './docker-answers.js';
import { OperationError } from './errors.js';
import { classifyAddress } from './network.js';
import { isIsolated, readUsedPorts } from './ports.js';

export function readAddresses(interfaces = os.networkInterfaces()): HostAddress[] {
  return Object.entries(interfaces).flatMap(([name, entries = []]) =>
    entries.flatMap(({ address, family }): HostAddress[] => {
      const kind = classifyAddress(name, address);
      if (!kind) return [];
      return [{ address, family: family === 'IPv6' ? 'ipv6' : 'ipv4', interface: name, kind }];
    }),
  );
}

async function readStorage(folder: string) {
  try {
    const { blocks, bavail, bsize } = await statfs(folder);
    return { storageTotal: blocks * bsize, storageFree: bavail * bsize };
  } catch {
    return { storageTotal: null, storageFree: null };
  }
}

type FromDocker = Pick<
  HostReport,
  | 'hostname'
  | 'os'
  | 'kernel'
  | 'architecture'
  | 'docker'
  | 'addresses'
  | 'usedPorts'
  | 'containers'
>;

async function readContainers(docker: Docker, managerId: string) {
  const label = [`${LABELS.managed}=true`, `${LABELS.manager}=${managerId}`];
  const query = { all: 'true', filters: JSON.stringify({ label }) };
  const containers = await docker.get(containerListSchema, '/containers/json', { query });
  return containers.slice(0, 2000).map((item) => ({
    id: item.Id,
    name: nameOf(item),
    instanceId: item.Labels[LABELS.instance] ?? null,
    state: item.State,
  }));
}

async function readDocker(docker: Docker, managerId: string): Promise<FromDocker> {
  const addresses = readAddresses().slice(0, 500);
  try {
    const engine = await docker.engine();
    const info = await docker.get(infoSchema, '/info');
    return {
      hostname: info.Name,
      os: info.OperatingSystem,
      kernel: engine.kernel,
      architecture: engine.architecture,
      docker: {
        state: 'ready',
        version: engine.version,
        apiVersion: engine.apiVersion,
        rootless: info.SecurityOptions.some((option) => option.includes('rootless')),
        storageDriver: info.Driver,
        runningContainers: info.ContainersRunning,
        totalContainers: info.Containers,
      },
      addresses: (await isIsolated(docker)) ? [] : addresses,
      usedPorts: await readUsedPorts(docker),
      containers: await readContainers(docker, managerId),
    };
  } catch (error) {
    const unsupported = error instanceof UnsupportedEngine;
    if (!unsupported && !(error instanceof OperationError)) throw error;
    return {
      hostname: os.hostname(),
      os: null,
      kernel: os.type() === 'Linux' ? os.release() : null,
      architecture: os.arch() === 'x64' ? 'amd64' : os.arch(),
      docker: { state: unsupported ? 'unsupported' : 'unavailable', reason: error.message },
      addresses,
      usedPorts: null,
      containers: null,
    };
  }
}

/** A problem with Docker becomes part of the report, so that it does not hide the rest. */
export async function readReport(
  docker: Docker,
  dataFolder: string,
  managerId: string,
): Promise<HostReport> {
  const cpus = os.cpus();
  const model = cpus[0]?.model.trim();
  return {
    ...(await readDocker(docker, managerId)),
    ...(await readStorage(dataFolder)),
    cpuModel: !model || model === 'unknown' ? null : model,
    cpuCount: cpus.length,
    // Windows has no such number, and Node.js answers 0.
    load: os.platform() === 'win32' ? null : (os.loadavg()[0] ?? null),
    memoryTotal: os.totalmem(),
    memoryAvailable: os.freemem(),
    bootedAt: Math.round(Date.now() / 1000 - os.uptime()) * 1000,
  };
}
