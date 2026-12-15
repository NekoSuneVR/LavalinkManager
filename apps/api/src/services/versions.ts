import { type Db, newId, type Row } from '@lavalink-manager/db';
import {
  ageOf,
  channelIncludes,
  channelOf,
  type DistributionAdapter,
  newestFirst,
  type PlatformAdapter,
  serverAdapterFor,
} from '@lavalink-manager/lavalink';
import type {
  Compatibility,
  Release,
  ReleaseDetails,
  releaseFilterSchema,
  ResolvedSoftware,
  Software,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import { badRequest, conflict, isUniqueViolation, notFound } from '../errors.js';
import { displayName, type StoredJar } from './artifacts.js';
import { type Catalogue, hasOnlineSource } from './catalogue.js';

export type ReleaseRow = Row<'releases'>;
export const architecturesSchema = z.array(z.string());

/** By version, and nightly builds after them by date. */
function newestRowFirst(a: ReleaseRow, b: ReleaseRow): number {
  if (a.channel === 'nightly' && b.channel === 'nightly') {
    return (b.published_at ?? 0) - (a.published_at ?? 0);
  }
  if (a.channel === 'nightly' || b.channel === 'nightly') return a.channel === 'nightly' ? 1 : -1;
  return newestFirst(a.version, b.version);
}

/** Every version of one server build, newest first. */
export async function releaseRows(db: Db, distributionId: string): Promise<ReleaseRow[]> {
  const rows = await db
    .selectFrom('releases')
    .selectAll()
    .where('distribution_id', '=', distributionId)
    .execute();
  return rows.sort(newestRowFirst);
}

/** Each platform is judged by itself, because an instance can serve several. */
function compatibilityOf(
  adapter: DistributionAdapter,
  version: string,
  platforms: readonly PlatformAdapter[],
): Compatibility[] {
  const facts = {
    distributionId: adapter.id,
    version,
    lavalinkVersion: adapter.lavalinkVersion(version),
  };
  return platforms.map((platform) => {
    const { status, summary, notes, evidence } = platform.checkCompatibility(facts);
    return {
      platformId: platform.id,
      platformName: platform.displayName,
      status,
      summary,
      notes: [...notes],
      evidence: evidence.map((item) => ({ ...item })),
    };
  });
}

/** The versions that are known. `VersionChecks` finds new ones. */
export class Versions {
  constructor(
    private readonly db: Db,
    private readonly catalogue: Catalogue,
  ) {}

  // Reading --------------------------------------------------------------------------------------

  async list(filter: z.output<typeof releaseFilterSchema> = {}): Promise<Release[]> {
    const platforms = await this.catalogue.platformAdapters();
    const result: Release[] = [];
    for (const adapter of await this.catalogue.adapters()) {
      if (filter.distribution !== undefined && filter.distribution !== adapter.id) continue;
      const rows = await releaseRows(this.db, adapter.id);
      const shown = rows.filter((row) => !filter.channel || row.channel === filter.channel);
      result.push(...(await this.#describe(adapter, rows, shown, platforms)));
    }
    return result;
  }

  async get(id: string): Promise<ReleaseDetails> {
    const { adapter, row, rows } = await this.find(id);
    const platforms = await this.catalogue.platformAdapters();
    const [release] = await this.#describe(adapter, rows, [row], platforms);
    if (!release) throw notFound('Version');
    return {
      ...release,
      notes: row.notes,
      compatibility: compatibilityOf(adapter, row.version, platforms),
    };
  }

  async find(id: string, db: Db = this.db) {
    const found = await db
      .selectFrom('releases')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!found) throw notFound('Version');
    const adapter = await this.catalogue.adapter(found.distribution_id, db);
    return { adapter, row: found, rows: await releaseRows(db, adapter.id) };
  }

  /** `all` are the versions to compare with, and `shown` those to describe. */
  async #describe(
    adapter: DistributionAdapter,
    all: readonly ReleaseRow[],
    shown: readonly ReleaseRow[],
    platforms: readonly PlatformAdapter[],
  ): Promise<Release[]> {
    if (shown.length === 0) return [];
    const ids = shown.map(({ id }) => id);
    const images = await this.db
      .selectFrom('release_images')
      .selectAll()
      .where('release_id', 'in', ids)
      .execute();
    const files = await this.db
      .selectFrom('release_files')
      .selectAll()
      .where('release_id', 'in', ids)
      .orderBy('name')
      .execute();
    const present = all.filter((row) => row.withdrawn === 0);
    const stable = present.filter((row) => row.channel === 'stable').map((row) => row.version);
    const newestNightly = present.find((row) => row.channel === 'nightly')?.id;

    return shown.map((row): Release => {
      const nightlyAge = row.id === newestNightly ? 'current' : 'outdated';
      return {
        id: row.id,
        distributionId: adapter.id,
        distributionName: adapter.displayName,
        version: row.version,
        channel: row.channel,
        age: row.channel === 'nightly' ? nightlyAge : ageOf(row.version, stable),
        server: serverAdapterFor(adapter.lavalinkVersion(row.version))?.id ?? null,
        publishedAt: row.published_at,
        url: row.url,
        withdrawn: row.withdrawn === 1,
        minimumJava: adapter.minimumJava(row.version),
        images: adapter.imageVariants.flatMap((variant) => {
          const image = images.find(
            (item) => item.release_id === row.id && item.variant === variant.id,
          );
          if (!image || adapter.image === null) return [];
          return {
            variant: variant.id,
            name: variant.displayName,
            reference: `${adapter.image}:${image.tag}@${image.digest}`,
            digest: image.digest,
            architectures: architecturesSchema.parse(JSON.parse(image.architectures)),
            java: image.java,
            builtAt: image.built_at,
          };
        }),
        imagesCheckedAt: row.images_checked_at,
        files: files
          .filter((file) => file.release_id === row.id)
          .map((file) => ({
            name: file.name,
            size: file.size,
            sha256: file.sha256,
            source: file.url === null ? 'uploaded' : 'upstream',
          })),
        compatibility: compatibilityOf(adapter, row.version, platforms),
      };
    });
  }

  // Choosing -------------------------------------------------------------------------------------

  /** Finds out what an instance with these settings would run now. Changes nothing. */
  async resolve(software: Software): Promise<ResolvedSoftware> {
    const adapter = await this.catalogue.adapter(software.distributionId);
    const known = await this.catalogue.platformAdapters();
    const platforms = software.platformIds.map((id) => {
      const platform = known.find((item) => item.id === id);
      if (!platform) throw notFound('Platform');
      return platform;
    });
    const variant =
      software.variant === null
        ? adapter.imageVariants[0]
        : adapter.imageVariants.find(({ id }) => id === software.variant);
    if (!variant && software.variant !== null) {
      throw badRequest('unknown_variant', `${adapter.displayName} has no variant of this kind`);
    }

    const problems: string[] = [];
    const warnings: string[] = [];
    const rows = await releaseRows(this.db, adapter.id);
    const { version: choice } = software;
    const row =
      choice.mode === 'pinned'
        ? rows.find((item) => item.version === choice.version)
        : rows.find(
            (item) => item.withdrawn === 0 && channelIncludes(choice.channel, item.channel),
          );
    if (!row) {
      problems.push(
        choice.mode === 'pinned'
          ? `${adapter.displayName} ${choice.version} was not found.`
          : `No version of ${adapter.displayName} was found in this channel yet.`,
      );
      return { release: null, image: null, compatibility: [], problems, warnings };
    }

    const [release] = await this.#describe(adapter, rows, [row], platforms);
    if (!release) throw notFound('Version');
    const image = release.images.find((item) => item.variant === variant?.id) ?? null;
    const name = `${adapter.displayName} ${release.version}`;

    if (variant && !image) {
      problems.push(
        release.imagesCheckedAt === null
          ? `The registry was not asked for the image of ${name} yet. Open the version to do that.`
          : `${name} has no image of the kind “${variant.displayName}”.`,
      );
    } else if (!variant && release.files.length === 0) {
      problems.push(`${name} has neither an image nor a JAR file.`);
    }
    if (
      choice.mode === 'pinned' &&
      choice.digest !== null &&
      image !== null &&
      image.digest !== choice.digest
    ) {
      problems.push(`The image of ${name} was replaced since this version was pinned.`);
    }

    if (release.withdrawn) warnings.push(`The project has withdrawn ${name}.`);
    if (release.age === 'legacy') {
      warnings.push(`${name} belongs to an old generation. Choose a newer one if you can.`);
    } else if (release.age === 'outdated') {
      warnings.push(`There is a newer version than ${name}.`);
    }
    if (release.channel === 'nightly') {
      warnings.push('Nightly builds are made from unfinished code.');
    }
    if (image?.java != null && release.minimumJava !== null && image.java < release.minimumJava) {
      warnings.push(`The image has Java ${image.java}, but ${release.minimumJava} is needed.`);
    }
    const compatibility = compatibilityOf(adapter, row.version, platforms);
    return { release, image, compatibility, problems, warnings };
  }

  // Uploaded JAR files ---------------------------------------------------------------------------

  /** Adds an uploaded file as a version of a build that has no online source. */
  async addUpload(
    trx: Db,
    distributionId: string,
    jar: StoredJar,
    input: { readonly name: string; readonly version?: string | undefined },
  ): Promise<{ id: string; version: string }> {
    // Checked again, because the upload took a while.
    this.assertTakesUploads(await this.catalogue.adapter(distributionId, trx));
    const version = input.version ?? jar.version;
    if (version === null) {
      throw badRequest(
        'version_needed',
        'The file does not say which version it is. Enter the version yourself.',
      );
    }
    const id = newId();
    try {
      await trx
        .insertInto('releases')
        .values({
          id,
          distribution_id: distributionId,
          version,
          tag: version,
          channel: channelOf(version, false),
          published_at: null,
          notes: '',
          url: null,
          withdrawn: 0,
          images_checked_at: null,
          found_at: Date.now(),
        })
        .execute();
    } catch (error) {
      throw isUniqueViolation(error)
        ? conflict('version_taken', `There is already a version ${version}. Delete it first.`)
        : error;
    }
    await trx
      .insertInto('release_files')
      .values({
        id: newId(),
        release_id: id,
        name: displayName(input.name),
        size: jar.size,
        sha256: jar.sha256,
        url: null,
        artifact_sha256: jar.sha256,
      })
      .execute();
    return { id, version };
  }

  assertTakesUploads(adapter: DistributionAdapter): void {
    if (!hasOnlineSource(adapter)) return;
    throw conflict(
      'has_online_source',
      `${adapter.displayName} gets its versions from the internet. Add another build for your own files.`,
    );
  }

  /** Only uploaded versions can be deleted. Returns the files that it used. */
  async deleteUpload(trx: Db, id: string): Promise<{ name: string; files: string[] }> {
    const { adapter, row } = await this.find(id, trx);
    if (hasOnlineSource(adapter)) {
      throw conflict('not_uploaded', 'Only versions that you uploaded can be deleted');
    }
    const user = await trx
      .selectFrom('instances')
      .select('name')
      .where('distribution_id', '=', adapter.id)
      .where('pinned_version', '=', row.version)
      .executeTakeFirst();
    if (user) throw conflict('in_use', `The instance ${user.name} uses this version`);
    const files = await trx
      .selectFrom('release_files')
      .select('artifact_sha256')
      .where('release_id', '=', id)
      .execute();
    await trx.deleteFrom('releases').where('id', '=', id).execute();
    return {
      name: `${adapter.displayName} ${row.version}`,
      files: files.flatMap(({ artifact_sha256: sha256 }) => sha256 ?? []),
    };
  }
}
