import { z } from 'zod';

import { inSubnet, ipAddressSchema, subnetSchema } from './addresses.js';
import { addressKinds, usedPortSchema } from './agent.js';
import { resourceNameSchema } from './operations.js';

const port = z.number().int().min(1).max(65_535);
const noteSchema = z.string().trim().max(200).default('');

/** Roles of an address that no program can find out by itself. */
export const manualAddressKinds = ['advertised', 'nat', 'outbound'] as const;

export const saveAddressSchema = z.object({
  /** Can also be a domain name, because that is what bots often connect to. */
  address: z
    .string()
    .trim()
    .max(253)
    .regex(/^[A-Za-z0-9:](?:[A-Za-z0-9.:-]*[A-Za-z0-9:])?$/, {
      error: 'Use an IP address or a domain name',
    }),
  kind: z.enum(manualAddressKinds),
  note: noteSchema,
});

/** Ports that the manager may choose from by itself. */
export const portRangeSchema = z
  .object({ from: port, to: port })
  .refine(({ from, to }) => from <= to, { error: 'The end is before the start', path: ['to'] });

/** Keeps a port free for something else. */
export const saveReservationSchema = z.object({
  address: ipAddressSchema.default('0.0.0.0'),
  port,
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  note: noteSchema,
});

const portAllocationSchema = z.object({
  id: z.string(),
  address: z.string(),
  port,
  protocol: z.enum(['tcp', 'udp']),
  /** `null` for a reservation, and for an instance that you may not see. */
  instance: z.object({ id: z.string(), name: z.string() }).nullable(),
  reserved: z.boolean(),
  note: z.string(),
});
export type PortAllocation = z.infer<typeof portAllocationSchema>;

export const hostNetworkSchema = z.object({
  /** From the last report of the agent, and those that people added. */
  addresses: z.array(
    z.object({
      /** Set for those that can be removed. */
      id: z.string().nullable(),
      address: z.string(),
      /** `seen`: where the connection of the agent comes from. */
      kind: z.enum([...addressKinds, ...manualAddressKinds, 'seen']),
      /** Name of the interface, or a note. */
      detail: z.string(),
    }),
  ),
  range: z.object({ from: port, to: port }),
  allocations: z.array(portAllocationSchema),
  /** `null` when the host cannot tell. */
  usedPorts: z.array(usedPortSchema).nullable(),
  reportedAt: z.number().int().nullable(),
});
export type HostNetwork = z.infer<typeof hostNetworkSchema>;

export const managedNetworkSchema = z.object({
  id: z.string(),
  name: z.string(),
  subnet: z.string().nullable(),
  gateway: z.string().nullable(),
  ipv6: z.boolean(),
  /** Address of the host that outgoing connections use. `null`: the host decides. */
  outboundIpv4: z.string().nullable(),
  instances: z.array(z.object({ id: z.string(), name: z.string() })),
  createdAt: z.number().int(),
});
export type ManagedNetwork = z.infer<typeof managedNetworkSchema>;

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? null : value), schema.nullable().default(null));
export const saveNetworkSchema = z
  .object({
    name: resourceNameSchema.refine((name) => !['bridge', 'host', 'none'].includes(name), {
      error: 'Docker uses this name itself',
    }),
    subnet: optional(subnetSchema),
    gateway: optional(ipAddressSchema),
    ipv6: z.boolean().default(false),
    outboundIpv4: optional(z.ipv4({ error: 'Not a valid IPv4 address' })),
  })
  .refine(
    ({ subnet, gateway }) => gateway === null || (subnet !== null && inSubnet(gateway, subnet)),
    { error: 'The gateway has to be inside the address range', path: ['gateway'] },
  );
export type SaveNetwork = z.output<typeof saveNetworkSchema>;
