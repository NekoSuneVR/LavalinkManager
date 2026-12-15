import { z } from 'zod';

/**
 * Everything the manager can ask an agent to do. This list is the security boundary: an agent
 * accepts nothing else, and builds the Docker request itself from these fields. Schemas are strict,
 * so a field that is not listed is an error instead of being passed on.
 */

const text = (max: number) => z.string().max(max);
/** Full ID of a container, network or image. Names are refused, because they can be reused. */
const dockerId = z.string().regex(/^[a-f0-9]{64}$/, { error: 'Use the full 64-character ID' });
export const resourceNameSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,127}$/, {
  error: 'Use at least two letters or numbers, and - _ . but no spaces',
});
const resourceName = resourceNameSchema;
const port = z.number().int().min(1).max(65_535);
const protocol = z.enum(['tcp', 'udp']);
const ipAddress = z.union([z.ipv4(), z.ipv6()]);

/** Registry, path and tag, for example `ghcr.io/lavalink-devs/lavalink:4.3.0`. */
export const imageReferenceSchema = z
  .string()
  .max(255)
  .regex(/^(?:[a-z0-9.-]+(?::\d{1,5})?\/)?[a-z0-9]+(?:[._/-]+[a-z0-9]+)*(?::[\w][\w.-]{0,127})?$/, {
    error: 'Not a valid image name',
  });
export const imageDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

/** Folders where a volume would hide the system of the container. */
export const mountPathSchema = z
  .string()
  // The format of the archive that creates these folders allows no more.
  .max(99)
  .regex(/^(\/[\w.@-]+)+$/, { error: 'Use a full path such as /opt/Lavalink/plugins' })
  .refine((path) => !path.split('/').some((part) => part === '..' || part === '.'))
  .refine((path) => !/^\/(proc|sys|dev|etc|bin|sbin|lib|lib64|usr|run|var\/run)(\/|$)/.test(path), {
    error: 'This folder belongs to the system of the container',
  });

/** Files can only be written into the folder of the server. */
const serverFile = z
  .string()
  .max(99)
  .regex(/^\/opt\/Lavalink(\/[\w@-][\w.@-]*)+$/);

export const containerSpecSchema = z.strictObject({
  name: resourceName,
  /** An image that is already on the host, by content, so that a tag cannot change it. */
  imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  /** Stored as a label, to find the container of an instance again. */
  instanceId: resourceName,
  /** Labels that a person chose. They can never replace those of the manager. */
  labels: z
    .record(
      z.string().regex(/^(?!lavalink-manager\.)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/),
      text(1000),
    )
    .refine((labels) => Object.keys(labels).length <= 50),
  env: z
    .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_.]{0,127}$/), text(8192))
    .refine((env) => Object.keys(env).length <= 200),
  ports: z
    .array(
      z.strictObject({
        containerPort: port,
        protocol,
        /** Always given. Docker would otherwise publish the port on every interface. */
        hostAddress: ipAddress,
        hostPort: port,
      }),
    )
    .max(64),
  network: z
    .strictObject({
      id: dockerId,
      ipv4: z.ipv4().optional(),
      ipv6: z.ipv6().optional(),
      aliases: z.array(resourceName).max(10),
    })
    .nullable(),
  /** Uses the network of the host itself. Then there are no mapped ports or other networks. */
  hostNetwork: z.boolean(),
  dns: z.array(ipAddress).max(4),
  /** The image has only Java. Start `/opt/Lavalink/Lavalink.jar` in it, as an ordinary user. */
  runJar: z.boolean(),
  volumes: z
    .array(z.strictObject({ name: resourceName, path: mountPathSchema, readOnly: z.boolean() }))
    .max(16),
  memoryBytes: z
    .number()
    .int()
    .min(64 * 1024 * 1024),
  /** 1.5 means one and a half cores. */
  cpus: z.number().min(0.1).max(1024),
  maxProcesses: z.number().int().min(16).max(65_536),
  restart: z.enum(['no', 'on-failure', 'unless-stopped']),
  stopTimeoutSeconds: z.number().int().min(1).max(300),
});
export type ContainerSpec = z.infer<typeof containerSpecSchema>;

const containerPort = z.object({
  containerPort: z.number().int(),
  protocol: text(8),
  hostAddress: text(64).nullable(),
  hostPort: z.number().int().nullable(),
});
export const containerSummarySchema = z.object({
  id: text(64),
  name: text(255),
  image: text(512),
  state: text(32),
  /** Docker's own wording, for example "Up 3 hours". */
  status: text(128),
  managed: z.boolean(),
  instanceId: text(128).nullable(),
  ports: z.array(containerPort).max(500),
});
export type ContainerSummary = z.infer<typeof containerSummarySchema>;

export const containerDetailsSchema = z.object({
  id: text(64),
  name: text(255),
  imageId: text(128),
  instanceId: text(128).nullable(),
  state: text(32),
  exitCode: z.number().int(),
  outOfMemory: z.boolean(),
  restartCount: z.number().int(),
  startedAt: text(64).nullable(),
  networks: z.array(z.object({ name: text(255), ipv4: text(64), ipv6: text(64) })).max(100),
});

export const networkSummarySchema = z.object({
  id: text(64),
  name: text(255),
  driver: text(64),
  subnets: z.array(text(64)).max(20),
  managed: z.boolean(),
});
export const volumeSummarySchema = z.object({
  name: text(255),
  driver: text(64),
  managed: z.boolean(),
});
export const resourcesSchema = z.object({
  containers: z.array(containerSummarySchema).max(2000),
  networks: z.array(networkSummarySchema).max(2000),
  volumes: z.array(volumeSummarySchema).max(5000),
});
export type Resources = z.infer<typeof resourcesSchema>;

const nothing = z.null();
const byId = z.strictObject({ id: dockerId });
const none = z.strictObject({});

export const operations = {
  'host.report': { input: none, output: nothing },
  'resources.list': { input: none, output: resourcesSchema },

  /** Asks the registry what a tag means now, without downloading it. */
  'image.resolve': {
    input: z.strictObject({ reference: imageReferenceSchema }),
    output: z.object({ digest: imageDigestSchema, architectures: z.array(text(64)).max(100) }),
  },
  'image.pull': {
    input: z.strictObject({ reference: imageReferenceSchema, digest: imageDigestSchema }),
    output: z.object({ imageId: text(128), architecture: text(32), sizeBytes: z.number() }),
  },
  /** Only images that this agent downloaded, and only if no container uses them. */
  'image.remove': { input: z.strictObject({ imageId: imageDigestSchema }), output: nothing },

  'container.create': { input: containerSpecSchema, output: z.object({ id: text(64) }) },
  'container.inspect': { input: byId, output: containerDetailsSchema },
  'container.start': { input: byId, output: nothing },
  'container.stop': {
    input: z.strictObject({ id: dockerId, timeoutSeconds: z.number().int().min(1).max(300) }),
    output: nothing,
  },
  'container.restart': {
    input: z.strictObject({ id: dockerId, timeoutSeconds: z.number().int().min(1).max(300) }),
    output: nothing,
  },
  'container.kill': { input: byId, output: nothing },
  /** Fails while the container runs. Stop it first, so that nothing is lost by accident. */
  'container.remove': { input: byId, output: nothing },

  /**
   * Copies files into the folder of the server, before the container is started. Large ones are
   * downloaded from the manager with a ticket, and checked.
   */
  'container.write': {
    input: z.strictObject({
      id: dockerId,
      /** Who the server runs as. `null` if unknown: then everybody in the container may read. */
      owner: z
        .strictObject({ uid: z.number().int().min(0), gid: z.number().int().min(0) })
        .nullable(),
      /** Folders that the server has to be able to write to. */
      folders: z.array(mountPathSchema).max(16),
      files: z
        .array(
          z.union([
            z.strictObject({ path: serverFile, content: text(512 * 1024) }),
            z.strictObject({
              path: serverFile,
              ticket: z.string().regex(/^[\w-]{20,100}$/),
              sha256: z.string().regex(/^[a-f0-9]{64}$/),
              size: z.number().int().min(1),
            }),
          ]),
        )
        .max(64),
    }),
    output: nothing,
  },

  /** Asks the Lavalink server in one of our containers how it is doing. */
  'lavalink.check': {
    input: z.strictObject({
      id: dockerId,
      /** Only for a container in the network of the host: the address that it listens on. */
      hostAddress: ipAddress.nullable(),
      port,
      /** `null`: only ask for the version. */
      api: z.enum(['v4', 'v3']).nullable(),
      password: text(200),
    }),
    output: z.object({
      /** `refused`: nothing listens yet. `no-answer`: the agent cannot reach this network. */
      state: z.enum(['answers', 'unauthorised', 'refused', 'no-answer']),
      version: text(200).nullable(),
      sources: z.array(text(64)).max(200),
      plugins: z.array(z.object({ name: text(200), version: text(200) })).max(200),
      stats: z
        .object({
          players: z.number(),
          playingPlayers: z.number(),
          uptimeMs: z.number(),
          memoryUsed: z.number(),
          memoryLimit: z.number(),
          cpuLoad: z.number(),
        })
        .nullable(),
    }),
  },

  'network.create': {
    input: z.strictObject({
      name: resourceName,
      subnet: z.union([z.cidrv4(), z.cidrv6()]).nullable(),
      gateway: ipAddress.nullable(),
      ipv6: z.boolean(),
      /** Address of the host that outgoing connections use. */
      outboundIpv4: z.ipv4().nullable(),
    }),
    output: z.object({ id: text(64) }),
  },
  'network.remove': { input: byId, output: nothing },

  'volume.create': { input: z.strictObject({ name: resourceName }), output: nothing },
  /** Deletes the data in it. Fails while a container uses it. */
  'volume.remove': { input: z.strictObject({ name: resourceName }), output: nothing },

  'port.check': {
    input: z.strictObject({ address: ipAddress, port, protocol }),
    output: z.object({
      available: z.boolean(),
      /** Null if the port is free, or held by a program that is not a container. */
      container: text(255).nullable(),
    }),
  },
} as const satisfies Record<string, { input: z.ZodType; output: z.ZodType }>;

export type OperationName = keyof typeof operations;
export type OperationInput<N extends OperationName> = z.infer<(typeof operations)[N]['input']>;
export type OperationOutput<N extends OperationName> = z.infer<(typeof operations)[N]['output']>;

export const operationNames = Object.keys(operations) as [OperationName, ...OperationName[]];
