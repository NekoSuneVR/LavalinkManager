import { z } from 'zod';

import { exposures, ipAddressSchema, normaliseAddress } from './addresses.js';
import { mountPathSchema, operations, resourceNameSchema } from './operations.js';
import { releaseChannels, softwareSchema } from './versions.js';

const time = z.number().int();
const port = z.number().int().min(1).max(65_535);
const id = z.string().min(1).max(64);
const protocol = z.enum(['tcp', 'udp']);

export const DEFAULT_SERVER_PORT = 2333;
/** Folder of the server in every image that the manager runs. */
export const SERVER_FOLDER = '/opt/Lavalink';

export const instanceNameSchema = z
  .string()
  .trim()
  .min(1, { error: 'Enter a name' })
  .max(48)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.()-]*$/u, {
    error: 'Use letters, numbers, spaces and - _ . ( )',
  });

// Settings -----------------------------------------------------------------------------------------

/** Set by the manager itself. */
const reservedNames = new Set(['JAVA_TOOL_OPTIONS', 'SERVER_PORT', 'SERVER_ADDRESS']);
const secretName = /PASS(WORD|WD)?|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|CREDENTIAL/i;
const noDoubles = (items: readonly { readonly name: string }[]) =>
  new Set(items.map(({ name }) => name)).size === items.length;

const environmentSchema = z
  .array(
    z.object({
      name: z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, { error: 'Use letters, numbers and _' })
        .refine((name) => !reservedNames.has(name.toUpperCase()), {
          error: 'The manager sets this variable itself',
        })
        .refine((name) => !secretName.test(name), {
          error:
            'Everybody who may see this instance can read its variables, so passwords and tokens do not belong here',
        }),
      value: z.string().max(4096),
    }),
  )
  .max(100)
  .refine(noDoubles, { error: 'A variable is listed twice' });

/** Docker labels, for example for a reverse proxy that reads them. */
const labelsSchema = z
  .array(
    z.object({
      name: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/, { error: 'Not a valid label name' })
        .refine((name) => !name.startsWith('lavalink-manager.'), {
          error: 'The manager uses these labels itself',
        }),
      value: z.string().max(1000),
    }),
  )
  .max(50)
  .refine(noDoubles, { error: 'A label is listed twice' });

/** These would load other code, or run a command, past the checks for plugins. */
const unsafeJvmOption =
  /^-(javaagent|agentlib|agentpath|Xrun|Xbootclasspath|XX:(OnError|OnOutOfMemoryError|Flags|VMOptionsFile))/;
const jvmOptionsSchema = z
  .array(
    z
      .string()
      .max(200)
      .regex(/^-[\w:+=.,/%-]+$/, { error: 'An option starts with - and has no spaces' })
      .refine((option) => !unsafeJvmOption.test(option), {
        error: 'This option could run other code, so it is not allowed',
      })
      .refine((option) => !/^-(Xmx|XX:Max(RAMPercentage|HeapSize))/.test(option), {
        error: 'Set the Java memory in its own field',
      }),
  )
  .max(40);

const networkSettingsSchema = z
  .object({
    /** `bridge`: Docker's own network. `host`: no separate network, so Docker maps no ports. */
    mode: z.enum(['bridge', 'custom', 'host']),
    /** A network that the manager created. For `custom`. */
    networkId: id.nullable(),
    ipv4: z.ipv4({ error: 'Not a valid IPv4 address' }).nullable(),
    ipv6: z.ipv6({ error: 'Not a valid IPv6 address' }).overwrite(normaliseAddress).nullable(),
    /** Other names under which containers in the same network find it. */
    aliases: z.array(resourceNameSchema).max(10),
    /** Empty to use those of the host. */
    dns: z.array(ipAddressSchema).max(4),
  })
  .superRefine((network, context) => {
    const issue = (path: string, message: string) => {
      context.addIssue({ code: 'custom', path: [path], message });
    };
    if (network.mode === 'custom') {
      if (network.networkId === null) issue('networkId', 'Choose a network');
      return;
    }
    const own = 'Only for a network of your own';
    if (network.networkId !== null) issue('networkId', own);
    if (network.ipv4 !== null) issue('ipv4', own);
    if (network.ipv6 !== null) issue('ipv6', own);
    if (network.aliases.length > 0) issue('aliases', own);
    if (network.mode === 'host' && network.dns.length > 0) {
      issue('dns', 'In the network of the host, its own DNS servers are used');
    }
  });

const proxySchema = z.object({
  host: z
    .string()
    .trim()
    .max(253)
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9.:-]*[A-Za-z0-9])?$/, { error: 'Not a valid host name' }),
  port,
  /** Empty if it needs none. */
  user: z.string().max(200),
});

export const instanceSettingsSchema = z.object({
  memoryMb: z.number().int().min(256, { error: 'At least 256 MB' }).max(1_048_576),
  /** Java memory. `null`: the manager takes a part of the total. */
  heapMb: z.number().int().min(64, { error: 'At least 64 MB' }).nullable(),
  cpus: z.number().min(0.1, { error: 'At least 0.1' }).max(1024),
  maxProcesses: z.number().int().min(64, { error: 'At least 64' }).max(65_536),
  jvmOptions: jvmOptionsSchema,
  env: environmentSchema,
  labels: labelsSchema,
  restart: z.enum(['no', 'on-failure', 'unless-stopped']),
  stopTimeoutSeconds: z.number().int().min(1).max(300),
  /** Port of Lavalink inside the container. */
  serverPort: port,
  /** Folders whose content survives when the container is replaced. */
  storage: z
    .array(
      mountPathSchema.refine((path) => path !== SERVER_FOLDER, {
        error: 'Choose a folder inside it, because the server itself is in this one',
      }),
    )
    .max(8)
    .refine((paths) => paths.every((a) => !paths.some((b) => a.startsWith(`${b}/`))), {
      error: 'One folder is inside another',
    })
    .refine((paths) => new Set(paths).size === paths.length, { error: 'A folder is listed twice' }),
  network: networkSettingsSchema,
  /** Lavalink loads tracks through it. Its password is stored separately. */
  proxy: proxySchema.nullable(),
});
export type InstanceSettings = z.infer<typeof instanceSettingsSchema>;

export const defaultSettings: InstanceSettings = {
  memoryMb: 1024,
  heapMb: null,
  cpus: 1,
  maxProcesses: 512,
  jvmOptions: [],
  env: [],
  labels: [],
  restart: 'unless-stopped',
  stopTimeoutSeconds: 30,
  serverPort: DEFAULT_SERVER_PORT,
  storage: [],
  network: { mode: 'bridge', networkId: null, ipv4: null, ipv6: null, aliases: [], dns: [] },
  proxy: null,
};

/** The rest is for audio buffers and native code, which are outside of the Java heap. */
export const heapOf = ({
  heapMb,
  memoryMb,
}: Pick<InstanceSettings, 'heapMb' | 'memoryMb'>): number => heapMb ?? Math.floor(memoryMb * 0.6);

/** A port of the host that leads to the instance. */
export const bindingSchema = z.object({
  address: ipAddressSchema,
  /** `null`: the manager chooses a free one. */
  port: port.nullable(),
  /** `null`: the port of Lavalink. */
  containerPort: port.nullable(),
  protocol,
});
export type Binding = z.infer<typeof bindingSchema>;
export const defaultBindings: Binding[] = [
  { address: '127.0.0.1', port: null, containerPort: null, protocol: 'tcp' },
];
const bindingsSchema = z.array(bindingSchema).max(32);

const usedBindingSchema = z.object({
  address: z.string(),
  port,
  containerPort: port,
  protocol,
  exposure: z.enum(exposures),
});
export type UsedBinding = z.infer<typeof usedBindingSchema>;

// Requests -----------------------------------------------------------------------------------------

const tagsSchema = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,31}$/u, {
        error: 'A tag has only letters, numbers and - _ .',
      }),
  )
  .max(20)
  .overwrite((tags) => [...new Set(tags)].sort());
const descriptionSchema = z.string().trim().max(500);

const serverPasswordSchema = z
  .string()
  .min(12, { error: 'Use at least 12 characters' })
  .max(128)
  // It is sent as an HTTP header, which cannot carry anything else.
  .regex(/^[\x21-\x7e]+$/, { error: 'Use letters, numbers and symbols, without spaces' });
const proxyPasswordSchema = z.string().max(200).nullable();

const runShape = {
  software: softwareSchema,
  settings: instanceSettingsSchema,
  bindings: bindingsSchema,
};
const runShapeWithDefaults = {
  software: softwareSchema.default(softwareSchema.parse({})),
  settings: instanceSettingsSchema.default(defaultSettings),
  bindings: bindingsSchema.default(defaultBindings),
};
export type InstanceRun = z.infer<z.ZodObject<typeof runShape>>;

/** For the preview, before anything is saved. */
export const checkInstanceSchema = z.object({
  ...runShapeWithDefaults,
  hostId: id,
  /** When changing an existing one, so that it is not in its own way. */
  instanceId: id.optional(),
});

export const createInstanceSchema = z.object({
  ...runShapeWithDefaults,
  hostId: z.string().min(1, { error: 'Choose a host' }).max(64),
  name: instanceNameSchema,
  description: descriptionSchema.default(''),
  groupId: id.nullable().default(null),
  tags: tagsSchema.default([]),
  /** Left out to get a strong random one. */
  password: serverPasswordSchema.optional(),
  proxyPassword: proxyPasswordSchema.default(null),
  /** Needed when people on the internet could reach it. */
  confirmExposure: z.boolean().default(false),
  start: z.boolean().default(true),
});
export type CreateInstance = z.output<typeof createInstanceSchema>;

/** Nothing here touches the container. */
export const updateInstanceSchema = z
  .object({
    name: instanceNameSchema,
    description: descriptionSchema,
    groupId: id.nullable(),
    tags: tagsSchema,
    /** Text: why it is in maintenance. `null`: it is not. */
    maintenance: z.string().trim().max(200).nullable(),
  })
  .partial();

export const changeInstanceSchema = z.object({
  ...runShape,
  /** The revision that the person saw, so that nobody overwrites the work of somebody else. */
  revision: z.number().int(),
  /** Left out to keep the stored one. */
  proxyPassword: proxyPasswordSchema.optional(),
  confirmExposure: z.boolean().default(false),
  /** Use it now. Otherwise at the next start. */
  apply: z.boolean().default(false),
});

/**
 * `apply` uses changed settings. `recreate` makes a new container with the same version. `rebuild`
 * looks for the newest version that its settings allow, and downloads it.
 */
export const instanceActions = [
  'start',
  'stop',
  'kill',
  'restart',
  'apply',
  'recreate',
  'rebuild',
] as const;
export type InstanceAction = (typeof instanceActions)[number];
export const instanceActionSchema = z.object({ action: z.enum(instanceActions) });

export const cloneInstanceSchema = z.object({
  name: instanceNameSchema,
  hostId: id,
  start: z.boolean().default(false),
});
export const deleteInstanceQuerySchema = z.object({
  /** Also delete its storage folders. Otherwise they stay on the host. */
  storage: z.stringbool().default(false),
  /** Only forget it, because its host is gone. */
  forget: z.stringbool().default(false),
});
export const instancePasswordSchema = z.object({ password: z.string() });
/** Without one, a strong random password is made. */
export const changeInstancePasswordSchema = z.object({
  password: serverPasswordSchema.optional(),
});

export const instanceExportSchema = z.object({
  format: z.literal('lavalink-manager-instance', {
    error: 'This is not an instance that Lavalink Manager exported',
  }),
  version: z.literal(1, { error: 'This file is from a newer version of Lavalink Manager' }),
  exportedAt: z.string(),
  name: instanceNameSchema,
  description: descriptionSchema,
  tags: tagsSchema,
  ...runShape,
});
export type InstanceExport = z.infer<typeof instanceExportSchema>;
export const importInstanceSchema = z.object({
  hostId: id,
  name: instanceNameSchema,
  data: instanceExportSchema,
  confirmExposure: z.boolean().default(false),
  start: z.boolean().default(false),
});

// Groups -------------------------------------------------------------------------------------------

export const groupSchema = z.object({
  id: z.string(),
  name: z.string(),
  instanceCount: z.number().int(),
});
export type Group = z.infer<typeof groupSchema>;
export const saveGroupSchema = z.object({ name: z.string().trim().min(1).max(64) });

// Answers ------------------------------------------------------------------------------------------

/**
 * `new`: never started. `failed`: it should run but does not. `restarting`: Docker starts it again
 * and again. `missing`: somebody removed its container. `unknown`: its host is not connected.
 */
export const instanceStates = [
  'new',
  'running',
  'restarting',
  'stopped',
  'failed',
  'missing',
  'unknown',
] as const;

/** Parts that differ between what is set and what runs. */
export const changedParts = [
  'version',
  'resources',
  'java',
  'network',
  'storage',
  'passwords',
] as const;
export type ChangedPart = (typeof changedParts)[number];

export const instanceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  host: z.object({ id: z.string(), name: z.string(), online: z.boolean() }),
  group: z.object({ id: z.string(), name: z.string() }).nullable(),
  tags: z.array(z.string()),
  maintenance: z.string().nullable(),
  state: z.enum(instanceStates),
  software: softwareSchema,
  settings: instanceSettingsSchema,
  hasProxyPassword: z.boolean(),
  bindings: z.array(usedBindingSchema),
  /** What its container really runs. `null` before the first start. */
  deployed: z
    .object({
      version: z.string(),
      channel: z.enum(releaseChannels),
      /** Which API it offers. `null` when the manager does not know this version. */
      server: z.enum(['v4', 'v3']).nullable(),
      /** Image with its digest, or the name and checksum of a JAR file. */
      source: z.string(),
      containerName: z.string(),
      at: time,
      /** False when the agent had no way to ask Lavalink whether it works. */
      verified: z.boolean(),
      bindings: z.array(usedBindingSchema),
    })
    .nullable(),
  /** Not in use yet. Empty when everything runs as it is set. */
  pending: z.array(z.enum(changedParts)),
  activity: z
    .object({
      jobId: z.string(),
      type: z.string(),
      progress: z.number(),
      message: z.string().nullable(),
    })
    .nullable(),
  /** Why the last action failed, until one succeeds. */
  problem: z.object({ message: z.string(), at: time }).nullable(),
  revision: z.number().int(),
  createdAt: time,
});
export type Instance = z.infer<typeof instanceSchema>;

export const instanceCheckSchema = z.object({
  /** Reasons why it cannot work. */
  problems: z.array(z.string()),
  warnings: z.array(z.string()),
  /** What would run. */
  version: z.string().nullable(),
  bindings: z.array(usedBindingSchema),
  /** True if an administrator has to agree to public access. */
  exposed: z.boolean(),
});
export type InstanceCheck = z.infer<typeof instanceCheckSchema>;

/** What Lavalink itself says at this moment. */
export const instanceStatusSchema = operations['lavalink.check'].output;
export type InstanceStatus = z.infer<typeof instanceStatusSchema>;

export const connectivitySchema = z.object({
  checkedAt: time,
  results: z.array(
    z.object({
      from: z.enum(['host', 'manager']),
      target: z.string(),
      outcome: z.enum(['reachable', 'refused', 'no-answer', 'unauthorised', 'not-tested']),
      explanation: z.string(),
    }),
  ),
  /** What could stop connections, or wrongly allow them. */
  findings: z.array(z.object({ level: z.enum(['info', 'warning']), text: z.string() })),
});
export type Connectivity = z.infer<typeof connectivitySchema>;

// Resources ----------------------------------------------------------------------------------------

interface HostResources {
  readonly memoryTotal: number;
  readonly memoryAvailable: number | null;
  readonly cpuCount: number;
}

/** Compares what is asked for with what the host has. Only warnings: sharing can be fine. */
export function resourceWarnings(
  settings: InstanceSettings,
  host: HostResources | null,
  others: readonly Pick<InstanceSettings, 'memoryMb'>[],
): string[] {
  const { memoryMb, cpus } = settings;
  const warnings: string[] = [];
  const heap = heapOf(settings);
  if (heap >= memoryMb) {
    warnings.push(
      `Java may use ${heap} MB, but the container has only ${memoryMb} MB. Docker will stop it when that is full.`,
    );
  } else if (heap > memoryMb * 0.8) {
    warnings.push(
      'Java gets more than 80% of the memory. Lavalink also needs some outside of Java, so Docker may stop it.',
    );
  }
  if (memoryMb < 512) {
    warnings.push('Lavalink may not start with less than 512 MB, depending on its plugins.');
  }
  if (!host) {
    warnings.push('The host has not reported its resources, so they cannot be compared.');
    return warnings;
  }
  const toMb = (bytes: number) => Math.floor(bytes / 1024 / 1024);
  const total = toMb(host.memoryTotal);
  const all = others.reduce((sum, item) => sum + item.memoryMb, memoryMb);
  if (memoryMb > total) {
    warnings.push(`The host has only ${total} MB of memory.`);
  } else if (all > total) {
    warnings.push(`All instances on this host together may use ${all} MB, but it has ${total} MB.`);
  } else if (host.memoryAvailable !== null && memoryMb > toMb(host.memoryAvailable)) {
    warnings.push(`Only ${toMb(host.memoryAvailable)} MB of memory is free on the host right now.`);
  }
  if (cpus > host.cpuCount) {
    warnings.push(`The host has only ${host.cpuCount} processor threads.`);
  }
  return warnings;
}
