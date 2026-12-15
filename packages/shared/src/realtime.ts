import { z } from 'zod';

import { hostStates } from './hosts.js';
import type { Permission } from './permissions.js';
import { jobSchema } from './schemas.js';

/** Live channels and the permission each one needs. Later phases add their own. */
export const channelPermissions = {
  jobs: 'jobs.read',
  /** Only events of hosts that the person may see. */
  hosts: 'hosts.read',
  /** Only events of instances that the person may see. */
  instances: 'instances.read',
} as const satisfies Record<string, Permission>;

export type Channel = keyof typeof channelPermissions;
const channelSchema = z.enum(Object.keys(channelPermissions) as [Channel, ...Channel[]]);

export const clientMessageSchema = z.object({
  type: z.enum(['subscribe', 'unsubscribe']),
  channel: channelSchema,
});

export const serverMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribed'), channel: channelSchema }),
  z.object({ type: z.literal('unsubscribed'), channel: channelSchema }),
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
  // Two entries with the same type are not allowed, so events have their own union.
  z.discriminatedUnion('channel', [
    z.object({ type: z.literal('event'), channel: z.literal('jobs'), data: jobSchema }),
    z.object({
      type: z.literal('event'),
      channel: z.literal('hosts'),
      /** Null when the host was deleted. Load the host again to see what changed. */
      data: z.object({ id: z.string(), state: z.enum(hostStates).nullable() }),
    }),
    z.object({
      type: z.literal('event'),
      channel: z.literal('instances'),
      /** Something about it changed, or it was deleted. Load it again to see what. */
      data: z.object({ id: z.string(), hostId: z.string() }),
    }),
  ]),
]);
export type HostEvent = Extract<
  z.infer<typeof serverMessageSchema>,
  { channel: 'hosts'; type: 'event' }
>['data'];
export type InstanceEvent = Extract<
  z.infer<typeof serverMessageSchema>,
  { channel: 'instances'; type: 'event' }
>['data'];
export type ServerMessage = z.infer<typeof serverMessageSchema>;
