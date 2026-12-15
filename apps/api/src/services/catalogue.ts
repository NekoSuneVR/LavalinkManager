import { type Db, flag, newId, type Row } from '@lavalink-manager/db';
import {
  createCustomDistribution,
  createCustomPlatform,
  discord,
  type DistributionAdapter,
  officialLavalink,
  type PlatformAdapter,
} from '@lavalink-manager/lavalink';
import type {
  Distribution,
  Platform,
  saveDistributionSchema,
  savePlatformSchema,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import { conflict, isUniqueViolation, notFound } from '../errors.js';

const builtInDistributions: readonly DistributionAdapter[] = [officialLavalink];
const builtInPlatforms: readonly PlatformAdapter[] = [discord];
const textList = z.array(z.string());

/** Without one, its versions are files that administrators upload. */
export const hasOnlineSource = (adapter: DistributionAdapter): boolean =>
  adapter.repository !== null || adapter.image !== null;

const toAdapter = (row: Row<'distributions'>): DistributionAdapter =>
  createCustomDistribution({
    id: row.id,
    displayName: row.name,
    repository: row.repository,
    image: row.image,
    nightlyTag: row.nightly_tag,
    followsLavalinkVersions: row.follows_lavalink === 1,
  });

const nameTaken = (error?: unknown): unknown =>
  error === undefined || isUniqueViolation(error)
    ? conflict('name_taken', 'This name is already in use')
    : error;
const builtIn = () =>
  conflict('built_in', 'This is part of Lavalink Manager and cannot be changed');

function assertFreeName(name: string, taken: readonly { readonly displayName: string }[]) {
  if (taken.some((item) => item.displayName.toLowerCase() === name.toLowerCase())) {
    throw nameTaken();
  }
}

/** Server builds and voice platforms: those in code, and those that administrators added. */
export class Catalogue {
  constructor(private readonly db: Db) {}

  // Server builds --------------------------------------------------------------------------------

  async adapters(db: Db = this.db): Promise<DistributionAdapter[]> {
    const rows = await db.selectFrom('distributions').selectAll().orderBy('name').execute();
    return [...builtInDistributions, ...rows.map(toAdapter)];
  }

  async adapter(id: string, db: Db = this.db): Promise<DistributionAdapter> {
    const adapter = (await this.adapters(db)).find((item) => item.id === id);
    if (!adapter) throw notFound('Server build');
    return adapter;
  }

  async distributions(db: Db = this.db): Promise<Distribution[]> {
    const adapters = await this.adapters(db);
    const custom = await db
      .selectFrom('distributions')
      .select(['id', 'follows_lavalink'])
      .execute();
    const checks = await db.selectFrom('distribution_checks').selectAll().execute();
    const releases = await db
      .selectFrom('releases')
      .select(['distribution_id', (eb) => eb.fn.countAll().as('count')])
      .where('withdrawn', '=', 0)
      .groupBy('distribution_id')
      .execute();
    const instances = await db
      .selectFrom('instances')
      .select(['distribution_id', (eb) => eb.fn.countAll().as('count')])
      .groupBy('distribution_id')
      .execute();
    const countIn = (rows: { distribution_id: string; count: unknown }[], id: string) =>
      Number(rows.find((row) => row.distribution_id === id)?.count ?? 0);

    return adapters.map((adapter) => {
      const own = custom.find((row) => row.id === adapter.id);
      const check = checks.find((row) => row.distribution_id === adapter.id);
      return {
        id: adapter.id,
        name: adapter.displayName,
        builtIn: own === undefined,
        repository: adapter.repository,
        image: adapter.image,
        nightlyTag: adapter.nightlyTag,
        followsLavalinkVersions: own === undefined || own.follows_lavalink === 1,
        variants: adapter.imageVariants.map(({ id, displayName }) => ({ id, name: displayName })),
        releaseCount: countIn(releases, adapter.id),
        instanceCount: countIn(instances, adapter.id),
        check: hasOnlineSource(adapter)
          ? {
              state: check?.state ?? 'never',
              succeededAt: check?.succeeded_at ?? null,
              error: check?.error ?? null,
              retryAt: check?.retry_at ?? null,
            }
          : null,
      };
    });
  }

  async distribution(id: string, db: Db = this.db): Promise<Distribution> {
    const found = (await this.distributions(db)).find((item) => item.id === id);
    if (!found) throw notFound('Server build');
    return found;
  }

  async createDistribution(
    trx: Db,
    input: z.output<typeof saveDistributionSchema>,
  ): Promise<string> {
    assertFreeName(input.name, builtInDistributions);
    const id = newId();
    try {
      await trx
        .insertInto('distributions')
        .values({
          id,
          name: input.name,
          repository: input.repository,
          image: input.image,
          nightly_tag: input.nightlyTag,
          follows_lavalink: flag(input.followsLavalinkVersions),
          created_at: Date.now(),
        })
        .execute();
    } catch (error) {
      throw nameTaken(error);
    }
    return id;
  }

  async updateDistribution(
    trx: Db,
    id: string,
    input: z.output<typeof saveDistributionSchema>,
  ): Promise<void> {
    const before = await this.#customDistribution(trx, id);
    assertFreeName(input.name, builtInDistributions);
    const sourceChanged = before.repository !== input.repository || before.image !== input.image;
    if (sourceChanged) {
      const uploaded = await this.#files(trx, id)
        .where('release_files.url', 'is', null)
        .executeTakeFirst();
      if (uploaded) {
        throw conflict(
          'has_uploads',
          'This build has uploaded files. Delete them first, or add another build for the online source.',
        );
      }
      await this.#assertUnused(trx, 'distribution', id, 'change its source');
      // What was found at the old source says nothing about the new one.
      await trx.deleteFrom('distribution_checks').where('distribution_id', '=', id).execute();
      await trx.deleteFrom('releases').where('distribution_id', '=', id).execute();
    }
    try {
      await trx
        .updateTable('distributions')
        .set({
          name: input.name,
          repository: input.repository,
          image: input.image,
          nightly_tag: input.nightlyTag,
          follows_lavalink: flag(input.followsLavalinkVersions),
        })
        .where('id', '=', id)
        .execute();
    } catch (error) {
      throw nameTaken(error);
    }
  }

  /** Returns the stored files that it used. */
  async deleteDistribution(trx: Db, id: string): Promise<string[]> {
    await this.#customDistribution(trx, id);
    await this.#assertUnused(trx, 'distribution', id, 'be deleted');
    const files = await this.#files(trx, id).execute();
    await trx.deleteFrom('releases').where('distribution_id', '=', id).execute();
    await trx.deleteFrom('distribution_checks').where('distribution_id', '=', id).execute();
    await trx.deleteFrom('distributions').where('id', '=', id).execute();
    return files.flatMap(({ artifact_sha256: sha256 }) => sha256 ?? []);
  }

  async #customDistribution(trx: Db, id: string): Promise<Row<'distributions'>> {
    if (builtInDistributions.some((item) => item.id === id)) throw builtIn();
    const row = await trx
      .selectFrom('distributions')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound('Server build');
    return row;
  }

  /** Files that this server stores. */
  #files = (trx: Db, distributionId: string) =>
    trx
      .selectFrom('release_files')
      .innerJoin('releases', 'releases.id', 'release_files.release_id')
      .select('artifact_sha256')
      .where('distribution_id', '=', distributionId)
      .where('artifact_sha256', 'is not', null);

  async #assertUnused(trx: Db, kind: 'distribution' | 'platform', id: string, what: string) {
    const used =
      kind === 'distribution'
        ? await trx
            .selectFrom('instances')
            .select('name')
            .where('distribution_id', '=', id)
            .executeTakeFirst()
        : await trx
            .selectFrom('instance_platforms')
            .innerJoin('instances', 'instances.id', 'instance_platforms.instance_id')
            .select('name')
            .where('platform_id', '=', id)
            .executeTakeFirst();
    if (used) throw conflict('in_use', `The instance ${used.name} uses this, so it cannot ${what}`);
  }

  // Voice platforms ------------------------------------------------------------------------------

  async platformAdapters(db: Db = this.db): Promise<PlatformAdapter[]> {
    const rows = await db.selectFrom('platforms').selectAll().orderBy('name').execute();
    return [
      ...builtInPlatforms,
      ...rows.map((row) =>
        createCustomPlatform({
          id: row.id,
          displayName: row.name,
          requiredPlugins: textList.parse(JSON.parse(row.required_plugins)),
          extraWebSocketPaths: textList.parse(JSON.parse(row.websocket_paths)),
        }),
      ),
    ];
  }

  async platforms(db: Db = this.db): Promise<Platform[]> {
    const instances = await db
      .selectFrom('instance_platforms')
      .select(['platform_id', (eb) => eb.fn.countAll().as('count')])
      .groupBy('platform_id')
      .execute();
    return (await this.platformAdapters(db)).map((adapter) => ({
      id: adapter.id,
      name: adapter.displayName,
      builtIn: builtInPlatforms.includes(adapter),
      requiredPlugins: [...adapter.requiredPlugins],
      extraWebSocketPaths: [...adapter.extraWebSocketPaths],
      instanceCount: Number(instances.find((row) => row.platform_id === adapter.id)?.count ?? 0),
    }));
  }

  async platform(id: string, db: Db = this.db): Promise<Platform> {
    const found = (await this.platforms(db)).find((item) => item.id === id);
    if (!found) throw notFound('Platform');
    return found;
  }

  /** Creates it if `id` is null. */
  async savePlatform(
    trx: Db,
    id: string | null,
    input: z.output<typeof savePlatformSchema>,
  ): Promise<string> {
    if (id !== null && (await this.platform(id, trx)).builtIn) throw builtIn();
    assertFreeName(input.name, builtInPlatforms);
    const values = {
      name: input.name,
      required_plugins: JSON.stringify(input.requiredPlugins),
      websocket_paths: JSON.stringify(input.extraWebSocketPaths),
    };
    try {
      if (id !== null) {
        await trx.updateTable('platforms').set(values).where('id', '=', id).execute();
        return id;
      }
      const created = newId();
      await trx
        .insertInto('platforms')
        .values({ id: created, ...values, created_at: Date.now() })
        .execute();
      return created;
    } catch (error) {
      throw nameTaken(error);
    }
  }

  async deletePlatform(trx: Db, id: string): Promise<void> {
    if ((await this.platform(id, trx)).builtIn) throw builtIn();
    await this.#assertUnused(trx, 'platform', id, 'be deleted');
    await trx.deleteFrom('platforms').where('id', '=', id).execute();
  }
}
