import { z } from 'zod';

import { operationNames } from './operations.js';

/** Raise when a message changes in a way that older agents or managers cannot handle. */
export const PROTOCOL_VERSION = 1;
/** The manager also accepts the previous version, so agents can be updated after it. */
export const SUPPORTED_PROTOCOLS: readonly number[] = [1];

export const MAX_AGENT_MESSAGE_BYTES = 1024 * 1024;
/** The manager sends a WebSocket ping this often. */
export const HEARTBEAT_MS = 15_000;
export const REPORT_MS = 30_000;
/** Without any message or ping for this long, the other side is considered gone. */
export const SILENCE_MS = 45_000;

export const LABELS = {
  managed: 'lavalink-manager.managed',
  /** ID of the manager that created it, so that two managers can share a host. */
  manager: 'lavalink-manager.manager',
  instance: 'lavalink-manager.instance',
  operation: 'lavalink-manager.operation',
} as const;

/** WebSocket close codes. The agent decides from these whether trying again makes sense. */
export const agentCloseCodes = {
  unauthorised: 4401,
  revoked: 4403,
  timeout: 4408,
  replaced: 4409,
  unsupported: 4426,
} as const;

const text = (max: number) => z.string().max(max);
const count = z.number().int().min(0);

export const addressKinds = ['public', 'private', 'tailscale', 'link-local', 'docker'] as const;
export const hostAddressSchema = z.object({
  address: text(64),
  family: z.enum(['ipv4', 'ipv6']),
  interface: text(64),
  kind: z.enum(addressKinds),
});
export type HostAddress = z.infer<typeof hostAddressSchema>;

export const usedPortSchema = z.object({
  protocol: z.enum(['tcp', 'udp']),
  address: text(64),
  port: z.number().int().min(1).max(65_535),
  /** Null when another program uses it. */
  container: text(255).nullable(),
});
export type UsedPort = z.infer<typeof usedPortSchema>;

export const dockerStateSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('ready'),
    version: text(64),
    apiVersion: text(16),
    rootless: z.boolean(),
    storageDriver: text(64),
    runningContainers: count,
    totalContainers: count,
  }),
  z.object({ state: z.enum(['unavailable', 'unsupported']), reason: text(500) }),
]);
export type DockerState = z.infer<typeof dockerStateSchema>;

/** What an agent tells about its host. Parts that could not be read are null, never guessed. */
export const hostReportSchema = z.object({
  hostname: text(255),
  os: text(255).nullable(),
  kernel: text(255).nullable(),
  architecture: text(32),
  cpuModel: text(255).nullable(),
  cpuCount: count,
  load: z.number().nullable(),
  memoryTotal: count,
  memoryAvailable: count.nullable(),
  /** Disk that holds the data of Docker volumes. */
  storageTotal: count.nullable(),
  storageFree: count.nullable(),
  bootedAt: z.number().int(),
  docker: dockerStateSchema,
  addresses: z.array(hostAddressSchema).max(500),
  usedPorts: z.array(usedPortSchema).max(5000).nullable(),
  /** Containers of this manager. `null` while Docker does not answer. */
  containers: z
    .array(
      z.object({
        id: text(64),
        name: text(255),
        instanceId: text(128).nullable(),
        state: text(32),
      }),
    )
    .max(2000)
    .nullable()
    .default(null),
});
export type HostReport = z.infer<typeof hostReportSchema>;

// Enrolment --------------------------------------------------------------------------------------

export const enrolRequestSchema = z.object({
  token: text(200).min(1),
  /** Ed25519 public key, SPKI in base64. */
  publicKey: text(200).min(1),
  agentVersion: text(64),
});
export const enrolResponseSchema = z.object({
  agentId: text(64),
  hostName: text(64),
  managerId: text(64),
});

/**
 * The text an agent signs to prove who it is. It contains the manager's address, so a fake manager
 * cannot pass the signature on to the real one.
 */
export const agentProof = (managerUrl: string, agentId: string, nonce: string): string =>
  ['lavalink-manager-agent', managerUrl, agentId, nonce].join('\n');

// Messages ---------------------------------------------------------------------------------------

const message = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({ v: z.number().int(), type: z.literal(type), payload });
/** Chosen by the manager. Repeating a command with the same ID never runs it twice. */
const operationId = z.string().regex(/^[\w-]{1,100}$/);

export const agentErrorCodes = [
  'invalid',
  'not_managed',
  'not_found',
  'conflict',
  'port_in_use',
  'docker_unavailable',
  'timeout',
  'cancelled',
  'failed',
] as const;
export type AgentErrorCode = (typeof agentErrorCodes)[number];

export const operationResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), output: z.unknown() }),
  z.object({ ok: z.literal(false), code: z.enum(agentErrorCodes), message: text(1000) }),
]);
export type OperationResult = z.infer<typeof operationResultSchema>;

export const toAgentSchema = z.discriminatedUnion('type', [
  message('challenge', z.object({ nonce: text(200) })),
  message('welcome', z.object({ protocol: z.number().int(), hostName: text(64) })),
  message(
    'command',
    z.object({
      operationId,
      operation: z.enum(operationNames),
      /** Checked against the schema of the operation before anything happens. */
      input: z.unknown(),
      /** A duration and not a time, because the clocks can differ. */
      timeoutMs: z.number().int().min(1000).max(3_600_000),
    }),
  ),
  message('cancel', z.object({ operationId })),
]);
export type ToAgent = z.infer<typeof toAgentSchema>;

export const fromAgentSchema = z.discriminatedUnion('type', [
  message(
    'authenticate',
    z.object({
      agentId: text(64),
      managerUrl: text(500),
      signature: text(200),
      protocols: z.array(z.number().int()).max(10),
      agentVersion: text(64),
    }),
  ),
  message('report', hostReportSchema),
  message(
    'progress',
    z.object({ operationId, percent: z.number().min(0).max(100), message: text(500) }),
  ),
  message(
    'result',
    z.object({
      operationId,
      result: operationResultSchema,
    }),
  ),
]);
export type FromAgent = z.infer<typeof fromAgentSchema>;

type WithoutVersion<T> = T extends { v: number } ? Omit<T, 'v'> : never;
export const encodeMessage = (content: WithoutVersion<ToAgent> | WithoutVersion<FromAgent>) =>
  JSON.stringify({ v: PROTOCOL_VERSION, ...content });

/** Returns null for anything that is not a known, valid message. */
export function decodeMessage<T extends z.ZodType>(schema: T, data: string): z.output<T> | null {
  try {
    const parsed = schema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
