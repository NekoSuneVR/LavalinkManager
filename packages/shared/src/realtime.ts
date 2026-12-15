import { z } from 'zod';

import type { Permission } from './permissions.js';
import { jobSchema } from './schemas.js';

/** Live channels and the permission each one needs. Later phases add their own. */
export const channelPermissions = {
  jobs: 'jobs.read',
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
  z.object({ type: z.literal('event'), channel: z.literal('jobs'), data: jobSchema }),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
