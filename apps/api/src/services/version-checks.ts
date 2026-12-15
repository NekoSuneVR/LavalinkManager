import { type Db, newId, type Row } from '@lavalink-manager/db';
import {
  channelOf,
  type DistributionAdapter,
  newestFirst,
  type ReleaseChannel,
  type ReleaseFile,
  releaseTags,
} from '@lavalink-manager/lavalink';
import type { ReleaseDetails } from '@lavalink-manager/shared';
import type { Logger } from 'pino';
import { z } from 'zod';

import { conflict } from '../errors.js';
import { type Catalogue, hasOnlineSource } from './catalogue.js';
import type { Github } from './github.js';
import type { JobContext, Jobs } from './jobs.js';
import type { ImageDetails, Registry } from './registry.js';
import { LimitedError } from './upstream.js';
import { architecturesSchema, releaseRows, type ReleaseRow, type Versions } from './versions.js';

const JOB = 'versions.refresh';
const MINUTE = 60_000;
const DAY = 86_400_000;
/** Images of older versions are looked up when somebody opens them. */
const IMAGES_TO_FOLLOW = 12;
const TAGS_TO_FOLLOW = 100;
const NIGHTLIES_TO_KEEP = 10;

interface FoundRelease {
  readonly version: string;
  readonly tag: string;
  readonly channel: ReleaseChannel;
  /** `null` when the source does not say. */
  readonly publishedAt: string | null;
  readonly notes: string;
  readonly url: string | null;
  readonly files: readonly ReleaseFile[];
}

interface FoundImage {
  readonly variant: string;
  readonly tag: string;
  readonly details: ImageDetails;
}

type CheckRow = Row<'distribution_checks'>;

function readable(error: unknown): string {
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return 'The answer could not be read';
  }
  return error instanceof Error ? error.message.slice(0, 500) : 'Unknown error';
}

/** Finds new versions on GitHub and in container registries. */
export class VersionChecks {
  constructor(
    private readonly db: Db,
    private readonly catalogue: Catalogue,
    private readonly versions: Versions,
    private readonly github: Github,
    private readonly registry: Registry,
    private readonly logger: Logger,
  ) {}

  readonly job = {
    type: JOB,
    payload: z.object({}),
    maxAttempts: 3,
    run: async ({ signal, progress }: JobContext): Promise<void> => {
      const adapters = (await this.catalogue.adapters()).filter(hasOnlineSource);
      const failed: string[] = [];
      const limited: string[] = [];
      let added = 0;
      for (const [index, adapter] of adapters.entries()) {
        await progress((index / adapters.length) * 100, `Checking ${adapter.displayName}`);
        const result = await this.refresh(adapter, signal);
        added += result.added;
        if (result.state === 'failed') failed.push(adapter.displayName);
        if (result.state === 'limited') limited.push(adapter.displayName);
      }
      const found = added === 1 ? 'Found 1 new version' : `Found ${added} new versions`;
      const waiting = limited.length > 0 ? `. Not allowed to check yet: ${limited.join(', ')}` : '';
      await progress(99, `${found}${waiting}`);
      if (failed.length > 0) throw new Error(`Could not check ${failed.join(', ')}`);
    },
  };

  /** Checks every six hours, and at once if it never did. Call once after starting. */
  async schedule(jobs: Jobs, enabled: boolean): Promise<void> {
    if (!enabled) {
      await this.db.deleteFrom('schedules').where('id', '=', JOB).execute();
      return;
    }
    const existing = await this.db
      .selectFrom('schedules')
      .select('id')
      .where('id', '=', JOB)
      .executeTakeFirst();
    if (existing) return;
    // A different minute for each installation, so that they do not all ask at the same moment.
    const minute = Math.floor(Math.random() * 60);
    await jobs.schedule(JOB, JOB, `${minute} */6 * * *`);
    await jobs.enqueue(JOB, {}, { scheduleId: JOB });
  }

  /** Never throws for a problem of the other side. It is stored, and shown next to the build. */
  async refresh(
    adapter: DistributionAdapter,
    signal: AbortSignal,
  ): Promise<{ state: 'ok' | 'limited' | 'failed' | 'recent'; added: number }> {
    const before = await this.db
      .selectFrom('distribution_checks')
      .selectAll()
      .where('distribution_id', '=', adapter.id)
      .executeTakeFirst();
    const now = Date.now();
    if (before?.retry_at != null && before.retry_at > now) return { state: 'limited', added: 0 };
    if (before?.state === 'ok' && before.checked_at > now - MINUTE) {
      return { state: 'recent', added: 0 };
    }

    let added = 0;
    try {
      added += await this.#refreshReleases(adapter, before?.etag ?? null);
      await this.#refreshImages(adapter, signal);
      added += await this.#refreshNightly(adapter);
      await this.#saveCheck(adapter, { state: 'ok', succeeded_at: Date.now() });
      return { state: 'ok', added };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof LimitedError) {
        const { message, retryAt } = error;
        await this.#saveCheck(adapter, { state: 'limited', error: message, retry_at: retryAt });
        return { state: 'limited', added };
      }
      this.logger.warn({ err: error, distribution: adapter.id }, 'Could not check for versions');
      await this.#saveCheck(adapter, { state: 'failed', error: readable(error) });
      return { state: 'failed', added };
    }
  }

  async #saveCheck(
    adapter: DistributionAdapter,
    result: Pick<CheckRow, 'state'> &
      Partial<Pick<CheckRow, 'succeeded_at' | 'error' | 'retry_at'>>,
  ): Promise<void> {
    const values = { error: null, retry_at: null, ...result, checked_at: Date.now() };
    await this.db.transaction().execute(async (trx) => {
      if (!(await this.#unchanged(trx, adapter))) return;
      await trx
        .insertInto('distribution_checks')
        .values({ distribution_id: adapter.id, etag: null, succeeded_at: null, ...values })
        .onConflict((c) => c.column('distribution_id').doUpdateSet(values))
        .execute();
    });
  }

  /** False if somebody deleted the build, or changed its source, while it was being checked. */
  async #unchanged(trx: Db, adapter: DistributionAdapter): Promise<boolean> {
    const now = (await this.catalogue.adapters(trx)).find(({ id }) => id === adapter.id);
    return now?.repository === adapter.repository && now.image === adapter.image;
  }

  // Releases -------------------------------------------------------------------------------------

  /** Returns how many are new. */
  async #refreshReleases(adapter: DistributionAdapter, etag: string | null): Promise<number> {
    if (adapter.repository !== null) {
      const answer = await this.github.releases(adapter.repository, etag);
      if (answer === null) return 0;
      return this.#storeReleases(adapter, answer.releases, answer.complete, answer.etag);
    }
    if (adapter.image === null) return 0;

    // An image without a repository: its tags are all there is to go by.
    const { tags, complete } = await this.registry.tags(adapter.image);
    const found = releaseTags(tags)
      .sort(newestFirst)
      .map((tag): FoundRelease => {
        const version = tag.replace(/^v/, '');
        const channel = channelOf(version, false);
        return { version, tag, channel, publishedAt: null, notes: '', url: null, files: [] };
      });
    const followed = found.slice(0, TAGS_TO_FOLLOW);
    return this.#storeReleases(
      adapter,
      followed,
      complete && followed.length === found.length,
      null,
    );
  }

  /** `complete`: there are no others, so a version that is missing here was withdrawn. */
  #storeReleases(
    adapter: DistributionAdapter,
    found: readonly FoundRelease[],
    complete: boolean,
    etag: string | null,
  ): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      if (!(await this.#unchanged(trx, adapter))) return 0;
      const rows = await releaseRows(trx, adapter.id);
      const known = new Map(rows.map((row) => [row.version, row.id]));
      const seen = new Set<string>();
      let added = 0;
      for (const release of found) {
        // Two tags can mean the same version, such as `v1.0.0` and `1.0.0`. The first one counts.
        if (seen.has(release.version)) continue;
        seen.add(release.version);
        const existing = known.get(release.version);
        if (existing === undefined) added += 1;
        await this.#storeRelease(trx, adapter.id, release, existing);
      }
      for (const row of rows) {
        if (!complete || row.channel === 'nightly' || seen.has(row.version)) continue;
        await trx.updateTable('releases').set({ withdrawn: 1 }).where('id', '=', row.id).execute();
      }
      // Together with the releases, so that an ETag is never kept without what it stands for.
      await trx
        .insertInto('distribution_checks')
        .values({
          distribution_id: adapter.id,
          etag,
          // Images are still missing, so this does not count as a check yet.
          state: 'failed',
          checked_at: 0,
          succeeded_at: null,
          error: 'The check was interrupted',
          retry_at: null,
        })
        .onConflict((c) => c.column('distribution_id').doUpdateSet({ etag }))
        .execute();
      return added;
    });
  }

  async #storeRelease(
    trx: Db,
    distributionId: string,
    release: FoundRelease,
    existing: string | undefined,
  ): Promise<void> {
    const values = {
      tag: release.tag,
      channel: release.channel,
      notes: release.notes,
      url: release.url,
      withdrawn: 0 as const,
      ...(release.publishedAt === null ? {} : { published_at: Date.parse(release.publishedAt) }),
    };
    const id = existing ?? newId();
    // Files that were downloaded for an instance stay known, unless the project replaced them.
    const before = await trx
      .selectFrom('release_files')
      .selectAll()
      .where('release_id', '=', id)
      .execute();
    if (existing === undefined) {
      await trx
        .insertInto('releases')
        .values({
          id,
          distribution_id: distributionId,
          version: release.version,
          published_at: null,
          images_checked_at: null,
          found_at: Date.now(),
          ...values,
        })
        .execute();
    } else {
      await trx.updateTable('releases').set(values).where('id', '=', id).execute();
      await trx.deleteFrom('release_files').where('release_id', '=', id).execute();
    }
    const files = new Map(release.files.map((file) => [file.name, file]));
    for (const file of files.values()) {
      const same = before.find(
        (item) => item.url === file.url && item.size === file.size && item.sha256 === file.sha256,
      );
      await trx
        .insertInto('release_files')
        .values({
          id: newId(),
          release_id: id,
          ...file,
          artifact_sha256: same?.artifact_sha256 ?? null,
        })
        .execute();
    }
  }

  // Images ---------------------------------------------------------------------------------------

  async #refreshImages(adapter: DistributionAdapter, signal: AbortSignal): Promise<void> {
    if (adapter.image === null) return;
    const now = Date.now();
    const due = (await releaseRows(this.db, adapter.id))
      .filter((row) => row.channel !== 'nightly' && row.withdrawn === 0)
      .slice(0, IMAGES_TO_FOLLOW)
      .filter(
        (row) =>
          row.images_checked_at === null ||
          row.images_checked_at < now - DAY ||
          // Images can appear some time after the release.
          (row.published_at ?? 0) > now - 7 * DAY,
      );
    for (const row of due) {
      signal.throwIfAborted();
      await this.#checkImages(adapter, row);
    }
  }

  /** Asks the registry about one version, at most once a minute. */
  async checkOne(id: string): Promise<ReleaseDetails> {
    const { adapter, row } = await this.versions.find(id);
    if (adapter.image === null) {
      throw conflict('no_image', `${adapter.displayName} has no container image`);
    }
    if (row.channel !== 'nightly' && (row.images_checked_at ?? 0) < Date.now() - MINUTE) {
      try {
        await this.#checkImages(adapter, row);
      } catch (error) {
        this.logger.warn({ err: error, release: id }, 'Could not check images');
        throw conflict('registry_failed', `${readable(error)}. Try again later.`);
      }
    }
    return this.versions.get(id);
  }

  async #checkImages(adapter: DistributionAdapter, row: ReleaseRow): Promise<void> {
    const { image } = adapter;
    if (image === null) return;
    const known = await this.#knownImages(row.id);

    const found: FoundImage[] = [];
    const kept: string[] = [];
    for (const { id: variant, tagSuffix } of adapter.imageVariants) {
      const digest = known.find((item) => item.variant === variant)?.digest;
      // Some projects write `v1.2.0` in one place and `1.2.0` in the other.
      for (const name of new Set([row.version, row.tag])) {
        const tag = `${name}${tagSuffix}`;
        const details = await this.registry.inspect(image, tag, digest);
        if (details === null) continue;
        if ('unchanged' in details) kept.push(variant);
        else found.push({ variant, tag, details });
        break;
      }
    }

    await this.db.transaction().execute(async (trx) => {
      if (!(await this.#unchanged(trx, adapter))) return;
      await this.#replaceImages(trx, row.id, found, kept);
      const builtAt = found[0]?.details.builtAt;
      await trx
        .updateTable('releases')
        .set({
          images_checked_at: Date.now(),
          // A registry does not say when a tag was published.
          ...(row.published_at === null && builtAt != null ? { published_at: builtAt } : {}),
        })
        .where('id', '=', row.id)
        .execute();
    });
  }

  #knownImages(releaseId: string) {
    return this.db
      .selectFrom('release_images')
      .selectAll()
      .where('release_id', '=', releaseId)
      .execute();
  }

  async #replaceImages(
    trx: Db,
    releaseId: string,
    found: readonly FoundImage[],
    kept: readonly string[],
  ): Promise<void> {
    let old = trx.deleteFrom('release_images').where('release_id', '=', releaseId);
    if (kept.length > 0) old = old.where('variant', 'not in', kept);
    await old.execute();
    for (const { variant, tag, details } of found) {
      await trx
        .insertInto('release_images')
        .values({
          release_id: releaseId,
          variant,
          tag,
          digest: details.digest,
          architectures: JSON.stringify(details.architectures),
          java: details.java,
          built_at: details.builtAt,
        })
        .execute();
    }
  }

  // Nightly builds -------------------------------------------------------------------------------

  /**
   * The tag moves to each new build. Every build that was seen becomes a version of its own, so
   * that an instance can stay on one, or go back to an earlier one.
   */
  async #refreshNightly(adapter: DistributionAdapter): Promise<number> {
    const { image, nightlyTag, repository } = adapter;
    if (image === null || nightlyTag === null) return 0;
    const latest = (await releaseRows(this.db, adapter.id)).find(
      (row) => row.channel === 'nightly',
    );
    const known = latest ? await this.#knownImages(latest.id) : [];

    let changed = false;
    const found: FoundImage[] = [];
    for (const { id: variant, tagSuffix } of adapter.imageVariants) {
      const tag = `${nightlyTag}${tagSuffix}`;
      const same = known.find((item) => item.variant === variant);
      const answer = await this.registry.inspect(image, tag, same?.digest);
      if (answer === null) continue;
      if (!('unchanged' in answer)) {
        changed = true;
        found.push({ variant, tag, details: answer });
      } else if (same) {
        const details = {
          digest: same.digest,
          architectures: architecturesSchema.parse(JSON.parse(same.architectures)),
          java: same.java,
          builtAt: same.built_at,
          revision: /\/commit\/([a-f0-9]{40})$/.exec(latest?.url ?? '')?.[1] ?? null,
        };
        found.push({ variant, tag, details });
      }
    }
    const base = found.find((item) => item.variant === adapter.imageVariants[0]?.id)?.details;
    if (!base || !changed) return 0;

    // Variants of another commit are still being built. A later check adds them.
    const images = found.filter((item) => item.details.revision === base.revision);
    const version = base.revision?.slice(0, 7) ?? base.digest.slice('sha256:'.length).slice(0, 12);
    return this.db.transaction().execute(async (trx) => {
      if (!(await this.#unchanged(trx, adapter))) return 0;
      const rows = await releaseRows(trx, adapter.id);
      const existing = rows.find((row) => row.version === version);
      const id = existing?.id ?? newId();
      const times = { published_at: base.builtAt, images_checked_at: Date.now() };
      if (existing) {
        await trx.updateTable('releases').set(times).where('id', '=', id).execute();
      } else {
        const hasPage = repository !== null && base.revision !== null;
        await trx
          .insertInto('releases')
          .values({
            id,
            distribution_id: adapter.id,
            version,
            tag: nightlyTag,
            channel: 'nightly',
            notes: '',
            url: hasPage ? `https://github.com/${repository}/commit/${base.revision}` : null,
            withdrawn: 0,
            found_at: Date.now(),
            ...times,
          })
          .execute();
      }
      await this.#replaceImages(trx, id, images, []);
      await this.#dropOldNightlies(trx, adapter.id);
      return existing ? 0 : 1;
    });
  }

  async #dropOldNightlies(trx: Db, distributionId: string): Promise<void> {
    const pinned = await trx
      .selectFrom('instances')
      .select('pinned_version')
      .where('distribution_id', '=', distributionId)
      .execute();
    const inUse = new Set(pinned.map((row) => row.pinned_version));
    const old = (await releaseRows(trx, distributionId))
      .filter((row) => row.channel === 'nightly')
      .slice(NIGHTLIES_TO_KEEP)
      .filter((row) => !inUse.has(row.version));
    for (const { id } of old) await trx.deleteFrom('releases').where('id', '=', id).execute();
  }
}
