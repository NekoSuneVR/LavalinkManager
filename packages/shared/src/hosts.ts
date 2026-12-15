import { z } from 'zod';

import { hostReportSchema } from './agent.js';

const time = z.number().int();
const hostNameSchema = z.string().trim().min(1).max(64);

/**
 * `waiting`: no agent has enrolled yet. `revoked`: its agent was shut out. `offline`: the last
 * report is out of date.
 */
export const hostStates = ['waiting', 'online', 'offline', 'revoked'] as const;

export const hostSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The machine that runs the manager itself. */
  local: z.boolean(),
  state: z.enum(hostStates),
  createdAt: time,
  agent: z
    .object({
      id: z.string(),
      version: z.string(),
      /** Start of the hash of its key. The agent shows the same in its log. */
      fingerprint: z.string(),
      enrolledAt: time,
      lastSeenAt: time.nullable(),
      /** Address the connection came from. Behind NAT this is the public one. */
      remoteAddress: z.string().nullable(),
      revokedAt: time.nullable(),
    })
    .nullable(),
  report: hostReportSchema.nullable(),
  reportedAt: time.nullable(),
});
export type Host = z.infer<typeof hostSchema>;

export const saveHostSchema = z.object({ name: hostNameSchema });

export const enrolmentSchema = z.object({
  token: z.string(),
  expiresAt: time,
  managerUrl: z.string(),
  image: z.string(),
});
export type Enrolment = z.infer<typeof enrolmentSchema>;
export const createdHostSchema = z.object({ host: hostSchema, enrolment: enrolmentSchema });
