import type {
  Binding,
  Instance,
  InstanceRun,
  InstanceSettings,
  Software,
} from '@lavalink-manager/shared';
import type { z } from 'zod';

/** A port as it stands in the form. Empty text: the manager chooses. */
export interface DraftBinding {
  readonly address: string;
  readonly port: string;
  readonly containerPort: string;
  readonly protocol: Binding['protocol'];
}

/** The settings of an instance while somebody types. Lists have one entry per line. */
export interface Draft {
  readonly software: Software;
  readonly memoryMb: string;
  readonly heapMb: string;
  readonly cpus: string;
  readonly maxProcesses: string;
  readonly restart: InstanceSettings['restart'];
  readonly stopTimeoutSeconds: string;
  readonly serverPort: string;
  readonly jvmOptions: string;
  readonly env: string;
  readonly labels: string;
  readonly storage: string;
  readonly mode: InstanceSettings['network']['mode'];
  readonly networkId: string | null;
  readonly ipv4: string;
  readonly ipv6: string;
  readonly aliases: string;
  readonly dns: string;
  readonly useProxy: boolean;
  readonly proxyHost: string;
  readonly proxyPort: string;
  readonly proxyUser: string;
  readonly bindings: readonly DraftBinding[];
}

const pairs = (items: readonly { name: string; value: string }[]) =>
  items.map(({ name, value }) => `${name}=${value}`).join('\n');
const textOf = (value: number | null) => (value === null ? '' : String(value));

export function toDraft({ software, settings, bindings }: InstanceRun): Draft {
  const { network, proxy } = settings;
  return {
    software,
    memoryMb: String(settings.memoryMb),
    heapMb: textOf(settings.heapMb),
    cpus: String(settings.cpus),
    maxProcesses: String(settings.maxProcesses),
    restart: settings.restart,
    stopTimeoutSeconds: String(settings.stopTimeoutSeconds),
    serverPort: String(settings.serverPort),
    jvmOptions: settings.jvmOptions.join('\n'),
    env: pairs(settings.env),
    labels: pairs(settings.labels),
    storage: settings.storage.join('\n'),
    mode: network.mode,
    networkId: network.networkId,
    ipv4: network.ipv4 ?? '',
    ipv6: network.ipv6 ?? '',
    aliases: network.aliases.join('\n'),
    dns: network.dns.join('\n'),
    useProxy: proxy !== null,
    proxyHost: proxy?.host ?? '',
    proxyPort: proxy ? String(proxy.port) : '',
    proxyUser: proxy?.user ?? '',
    bindings: bindings.map(({ address, port, containerPort, protocol }) => ({
      address,
      port: textOf(port),
      containerPort: textOf(containerPort),
      protocol,
    })),
  };
}

/** The API always tells the real port. The form leaves it empty when it is that of Lavalink. */
export const runOf = ({ software, settings, bindings }: Instance): InstanceRun => ({
  software,
  settings,
  bindings: bindings.map(({ address, port, containerPort, protocol }) => ({
    address,
    port,
    containerPort:
      settings.network.mode === 'host' || containerPort === settings.serverPort
        ? null
        : containerPort,
    protocol,
  })),
});

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
const toPairs = (text: string) =>
  lines(text).map((line) => {
    const at = line.indexOf('=');
    return at === -1
      ? { name: line, value: '' }
      : { name: line.slice(0, at).trim(), value: line.slice(at + 1) };
  });
/** Anything that is not a number stays text, so that the schema complains about it. */
const toNumber = (text: string): unknown => {
  const trimmed = text.trim();
  return trimmed === '' || Number.isNaN(Number(trimmed)) ? text : Number(trimmed);
};
const orNull = (text: string): string | null => text.trim() || null;
const numberOrNull = (text: string): unknown => (text.trim() === '' ? null : toNumber(text));

/** What the API gets. Has to be checked with its schema first. */
export function fromDraft(draft: Draft): {
  software: unknown;
  settings: unknown;
  bindings: unknown;
} {
  const isCustom = draft.mode === 'custom';
  return {
    software: draft.software,
    settings: {
      memoryMb: toNumber(draft.memoryMb),
      heapMb: numberOrNull(draft.heapMb),
      cpus: toNumber(draft.cpus),
      maxProcesses: toNumber(draft.maxProcesses),
      jvmOptions: lines(draft.jvmOptions),
      env: toPairs(draft.env),
      labels: toPairs(draft.labels),
      restart: draft.restart,
      stopTimeoutSeconds: toNumber(draft.stopTimeoutSeconds),
      serverPort: toNumber(draft.serverPort),
      storage: lines(draft.storage),
      network: {
        mode: draft.mode,
        networkId: isCustom ? draft.networkId : null,
        ipv4: isCustom ? orNull(draft.ipv4) : null,
        ipv6: isCustom ? orNull(draft.ipv6) : null,
        aliases: isCustom ? lines(draft.aliases) : [],
        dns: draft.mode === 'host' ? [] : lines(draft.dns),
      },
      proxy: draft.useProxy
        ? {
            host: draft.proxyHost,
            port: toNumber(draft.proxyPort),
            user: draft.proxyUser,
          }
        : null,
    },
    bindings: draft.bindings.map((binding) => ({
      address: binding.address.trim(),
      port: numberOrNull(binding.port),
      containerPort: draft.mode === 'host' ? null : numberOrNull(binding.containerPort),
      protocol: binding.protocol,
    })),
  };
}

export type ErrorOf = (path: string) => string | undefined;

/** The messages of the library are for programmers. Those that we wrote ourselves stay. */
function textOfIssue(issue: z.core.$ZodIssue): string {
  if (issue.code === 'invalid_type' && issue.expected === 'number') return 'Enter a number';
  if (issue.code === 'invalid_type' && issue.expected === 'int') return 'Enter a whole number';
  const isNumber = 'origin' in issue && ['number', 'int'].includes(issue.origin);
  if (isNumber && issue.code === 'too_small') return `At least ${issue.minimum}`;
  if (isNumber && issue.code === 'too_big') return `At most ${issue.maximum}`;
  return issue.message;
}

/** Finds the first message for a field, or for something inside it. */
export const errorFinder =
  (issues: readonly z.core.$ZodIssue[] | undefined): ErrorOf =>
  (path) => {
    const parts = path.split('.');
    const issue = issues?.find((item) =>
      parts.every((part, index) => String(item.path[index]) === part),
    );
    if (!issue) return undefined;
    // In a list, people need to know which line is meant.
    const line = issue.path[parts.length];
    const text = textOfIssue(issue);
    return typeof line === 'number' ? `Line ${line + 1}: ${text}` : text;
  };
