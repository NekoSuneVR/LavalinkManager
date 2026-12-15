import { z } from 'zod';

import { imageDigestSchema } from './operations.js';

const time = z.number().int();
const nameSchema = z.string().trim().min(1).max(64);

export const releaseChannels = ['stable', 'prerelease', 'beta', 'nightly'] as const;
export const releaseAges = ['current', 'outdated', 'legacy', 'unknown'] as const;
export const compatibilityStatuses = [
  'compatible',
  'update-available',
  'warning',
  'unsupported',
  'breaking-change',
  'unverified',
  'waiting-for-upstream',
] as const;

export const OFFICIAL_DISTRIBUTION = 'official';
export const DISCORD_PLATFORM = 'discord';

// Distributions and platforms ----------------------------------------------------------------------

/** GitHub repository as `owner/name`. */
const repositorySchema = z
  .string()
  .trim()
  .regex(/^[\w-]{1,39}\/(?!\.{1,2}$)[\w.-]{1,100}$/, {
    error: 'Use the form owner/name, as in the address on GitHub',
  });
/** Container image without a tag or digest. */
export const imageNameSchema = z
  .string()
  .trim()
  .max(200)
  .regex(/^(?:[a-z0-9.-]+(?::\d{1,5})?\/)?[a-z0-9]+(?:[._/-]+[a-z0-9]+)*$/, {
    error: 'Use the image name without a tag, for example ghcr.io/owner/name',
  });
export const imageTagSchema = z
  .string()
  .trim()
  .regex(/^\w[\w.-]{0,127}$/, { error: 'Not a valid tag' });

export const distributionSchema = z.object({
  id: z.string(),
  name: z.string(),
  builtIn: z.boolean(),
  /** GitHub repository whose releases are followed. */
  repository: z.string().nullable(),
  image: z.string().nullable(),
  nightlyTag: z.string().nullable(),
  /** Its version numbers are those of the Lavalink release that it is based on. */
  followsLavalinkVersions: z.boolean(),
  variants: z.array(z.object({ id: z.string(), name: z.string() })),
  releaseCount: z.number().int(),
  instanceCount: z.number().int(),
  /** `null` when it has no online source, so there is nothing to check. */
  check: z
    .object({
      state: z.enum(['never', 'ok', 'limited', 'failed']),
      /** Last time that everything was read successfully. */
      succeededAt: time.nullable(),
      error: z.string().nullable(),
      /** When the source accepts requests again, after it refused more. */
      retryAt: time.nullable(),
    })
    .nullable(),
});
export type Distribution = z.infer<typeof distributionSchema>;

const emptyAsNull = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? null : value), schema.nullable().default(null));

export const saveDistributionSchema = z
  .object({
    name: nameSchema,
    repository: emptyAsNull(repositorySchema),
    image: emptyAsNull(imageNameSchema),
    nightlyTag: emptyAsNull(imageTagSchema),
    followsLavalinkVersions: z.boolean().default(false),
    /** Its code will run on the hosts, so somebody has to take responsibility for it. */
    trusted: z.literal(true, { error: 'Confirm that you trust this code' }),
  })
  .refine(({ image, nightlyTag }) => nightlyTag === null || image !== null, {
    error: 'A nightly tag needs a container image',
    path: ['nightlyTag'],
  });

export const platformSchema = z.object({
  id: z.string(),
  name: z.string(),
  builtIn: z.boolean(),
  /** Maven `group:artifact` of plugins that it cannot work without. */
  requiredPlugins: z.array(z.string()),
  /** WebSocket paths that a reverse proxy has to pass on as well. */
  extraWebSocketPaths: z.array(z.string()),
  instanceCount: z.number().int(),
});
export type Platform = z.infer<typeof platformSchema>;

export const savePlatformSchema = z.object({
  name: nameSchema,
  requiredPlugins: z
    .array(
      z.string().regex(/^[\w.-]{1,100}:[\w.-]{1,100}$/, { error: 'Use the form group:artifact' }),
    )
    .max(20)
    .default([]),
  extraWebSocketPaths: z
    .array(z.string().regex(/^(\/[\w.-]{1,64}){1,8}$/, { error: 'Use a path such as /v4/name' }))
    .max(20)
    .default([]),
});

// Releases -----------------------------------------------------------------------------------------

export const compatibilitySchema = z.object({
  platformId: z.string(),
  platformName: z.string(),
  status: z.enum(compatibilityStatuses),
  summary: z.string(),
  notes: z.array(z.string()),
  evidence: z.array(z.object({ claim: z.string(), url: z.string(), checkedAt: z.string() })),
});
export type Compatibility = z.infer<typeof compatibilitySchema>;
/** Without the explanation, which is long and the same for many versions. */
const compatibilitySummarySchema = compatibilitySchema.omit({ notes: true, evidence: true });

export const releaseImageSchema = z.object({
  variant: z.string(),
  name: z.string(),
  /** With the digest, so that it always means the same image. */
  reference: z.string(),
  digest: imageDigestSchema,
  /** Docker names, for example `amd64` or `arm/v7`. */
  architectures: z.array(z.string()),
  /** Java major version inside. `null` when the image does not say. */
  java: z.number().int().nullable(),
  builtAt: time.nullable(),
});
export type ReleaseImage = z.infer<typeof releaseImageSchema>;

export const releaseFileSchema = z.object({
  name: z.string(),
  size: z.number().int(),
  /** `null` when the project publishes no checksum. */
  sha256: z.string().nullable(),
  source: z.enum(['upstream', 'uploaded']),
});

export const releaseSchema = z.object({
  id: z.string(),
  distributionId: z.string(),
  distributionName: z.string(),
  version: z.string(),
  channel: z.enum(releaseChannels),
  age: z.enum(releaseAges),
  /** Which adapter can manage it. `null`: none of them, or the version is unknown. */
  server: z.enum(['v4', 'v3']).nullable(),
  publishedAt: time.nullable(),
  url: z.string().nullable(),
  /** The project removed it after it was found. */
  withdrawn: z.boolean(),
  /** Lowest Java major version, if documented. */
  minimumJava: z.number().int().nullable(),
  images: z.array(releaseImageSchema),
  /** Last time the registry was asked. `null`: never, so that images may exist. */
  imagesCheckedAt: time.nullable(),
  files: z.array(releaseFileSchema),
  compatibility: z.array(compatibilitySummarySchema),
});
export type Release = z.infer<typeof releaseSchema>;

export const releaseDetailsSchema = releaseSchema.extend({
  notes: z.string(),
  compatibility: z.array(compatibilitySchema),
});
export type ReleaseDetails = z.infer<typeof releaseDetailsSchema>;

export const releaseFilterSchema = z.object({
  distribution: z.string().max(64).optional(),
  channel: z.enum(releaseChannels).optional(),
});

export const uploadJarQuerySchema = z.object({
  name: z.string().min(1).max(200),
  /** Needed only if the file does not say it. */
  version: imageTagSchema.optional(),
  /** Checked against the file if given. */
  sha256: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-f0-9]{64}$/, { error: 'A SHA-256 checksum has 64 characters, 0–9 and a–f' })
    .optional(),
});
export const MAX_SERVER_JAR_BYTES = 300 * 1024 * 1024;

// What an instance runs ----------------------------------------------------------------------------

/** Follow a channel, or stay on one version until somebody changes it. */
export const versionChoiceSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('channel'), channel: z.enum(releaseChannels) }),
  z.object({
    mode: z.literal('pinned'),
    version: z.string().min(1).max(200),
    /** Also refuse another image under the same version. */
    digest: imageDigestSchema.nullable().default(null),
  }),
]);

/** Distribution, platforms and version are independent. The defaults are official and Discord. */
export const softwareSchema = z.object({
  distributionId: z.string().min(1).max(64).default(OFFICIAL_DISTRIBUTION),
  platformIds: z
    .array(z.string().min(1).max(64))
    .min(1, { error: 'Choose at least one platform' })
    .max(20)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'A platform is listed twice' })
    .default([DISCORD_PLATFORM]),
  /** Image variant. `null` for the first one of the distribution. */
  variant: z.string().max(64).nullable().default(null),
  version: versionChoiceSchema.default({ mode: 'channel', channel: 'stable' }),
});
export type Software = z.infer<typeof softwareSchema>;

export const resolvedSoftwareSchema = z.object({
  release: releaseSchema.nullable(),
  image: releaseImageSchema.nullable(),
  compatibility: z.array(compatibilitySchema),
  /** Why it cannot run, in plain words. Empty if it can. */
  problems: z.array(z.string()),
  /** Worth knowing, but not in the way. */
  warnings: z.array(z.string()),
});
export type ResolvedSoftware = z.infer<typeof resolvedSoftwareSchema>;
