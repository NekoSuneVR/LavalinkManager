import { z } from 'zod';

/** What Docker answers. Only the fields that are used, because the rest differs per version. */

/** Docker often writes an empty list as null. */
export const list = <T extends z.ZodType>(item: T) =>
  z
    .array(item)
    .nullish()
    .transform((items) => items ?? []);

const labelsSchema = z
  .record(z.string(), z.string())
  .nullish()
  .transform((labels) => labels ?? {});
export type Labels = z.output<typeof labelsSchema>;

export const containerListSchema = list(
  z.object({
    Id: z.string(),
    Names: list(z.string()),
    Image: z.string(),
    State: z.string(),
    Status: z.string(),
    Labels: labelsSchema,
    Ports: list(
      z.object({
        IP: z.string().optional(),
        PrivatePort: z.number(),
        PublicPort: z.number().optional(),
        Type: z.string(),
      }),
    ),
  }),
);
export type ListedContainer = z.output<typeof containerListSchema>[number];

export const nameOf = ({ Id: id, Names: [name] }: ListedContainer): string =>
  name?.replace(/^\//, '') ?? id.slice(0, 12);

export const containerSchema = z.object({
  Id: z.string(),
  Name: z.string(),
  Image: z.string(),
  RestartCount: z.number(),
  State: z.object({
    Status: z.string(),
    ExitCode: z.number(),
    OOMKilled: z.boolean(),
    StartedAt: z.string(),
  }),
  Config: z.object({ Labels: labelsSchema }),
  HostConfig: z.object({ NetworkMode: z.string().default('') }).prefault({}),
  NetworkSettings: z.object({
    Networks: z.record(
      z.string(),
      z.object({ IPAddress: z.string().default(''), GlobalIPv6Address: z.string().default('') }),
    ),
  }),
});

export const networkSchema = z.object({
  Id: z.string(),
  Name: z.string(),
  Driver: z.string(),
  Labels: labelsSchema,
  IPAM: z.object({ Config: list(z.object({ Subnet: z.string().optional() })) }),
});

export const volumeSchema = z.object({
  Name: z.string(),
  Driver: z.string(),
  Labels: labelsSchema,
});

export const imageSchema = z.object({
  Id: z.string(),
  Architecture: z.string(),
  Size: z.number(),
});

export const distributionSchema = z.object({
  Descriptor: z.object({ digest: z.string() }),
  Platforms: list(z.object({ architecture: z.string(), os: z.string() })),
});

export const createdSchema = z.object({ Id: z.string() });

/** One line of the answer while an image is downloaded. */
export const downloadSchema = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  error: z.string().optional(),
  progressDetail: z
    .object({ current: z.number().optional(), total: z.number().optional() })
    .optional(),
});

export const infoSchema = z.object({
  Name: z.string(),
  OperatingSystem: z.string(),
  Driver: z.string(),
  Containers: z.number(),
  ContainersRunning: z.number(),
  SecurityOptions: list(z.string()),
});

export const networkModeSchema = z.object({ HostConfig: z.object({ NetworkMode: z.string() }) });
