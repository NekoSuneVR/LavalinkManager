import { setTimeout as delay } from 'node:timers/promises';

import type { Redactor } from '@lavalink-manager/crypto';
import { type Db, newId, type Row } from '@lavalink-manager/db';
import type { Job, Page } from '@lavalink-manager/shared';
import { Cron } from 'croner';
import type { Logger } from 'pino';
import type { z } from 'zod';

import { conflict, isUniqueViolation, notFound } from '../errors.js';
import type { Events } from '../events.js';

/** Throw to fail a job at once, because trying again cannot help. */
export class PermanentJobError extends Error {}

/** Reason of the signal when a person cancelled the job. Only then should it undo its work. */
export class JobCancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

export interface JobContext {
  readonly jobId: string;
  /** Aborted when the job is cancelled, the manager stops, or the lease is lost. */
  readonly signal: AbortSignal;
  /**
   * Runs `action` once. If the job is resumed later, the stored result is returned instead. The
   * action must be safe to repeat, because a crash can happen before the result is stored.
   */
  readonly step: <T>(name: string, action: () => Promise<T>) => Promise<T>;
  readonly progress: (percent: number, message?: string) => Promise<void>;
}

export interface JobDefinition<T extends z.ZodType = z.ZodType> {
  readonly type: string;
  readonly payload: T;
  readonly maxAttempts: number;
  run(context: JobContext, payload: z.infer<T>): Promise<void>;
}

export interface EnqueueOptions {
  /** Jobs with the same resource never run at the same time. */
  readonly resource?: string;
  readonly runAt?: number;
  readonly scheduleId?: string;
}

export interface JobTimings {
  readonly pollMs: number;
  readonly leaseMs: number;
  readonly retryBaseMs: number;
}

const defaultTimings: JobTimings = { pollMs: 1000, leaseMs: 30_000, retryBaseMs: 5000 };
const MAX_RETRY_MS = 3_600_000;

const toJob = (row: Row<'jobs'>): Job => ({
  id: row.id,
  type: row.type,
  state: row.state,
  resource: row.resource,
  attempts: row.attempts,
  maxAttempts: row.max_attempts,
  progress: row.progress,
  message: row.message,
  error: row.error,
  createdAt: row.created_at,
  runAt: row.run_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

function nextRun(cron: string): number {
  const next = new Cron(cron, { timezone: 'UTC' }).nextRun();
  if (!next) throw new Error(`Schedule ${cron} never runs`);
  return next.getTime();
}

interface Running {
  readonly controller: AbortController;
  readonly done: Promise<void>;
  cancelled: boolean;
}

export class Jobs {
  readonly #definitions = new Map<string, JobDefinition>();
  readonly #running = new Map<string, Running>();
  readonly #workerId = newId();
  readonly #timings: JobTimings;
  #stop: AbortController | null = null;
  #loop: Promise<void> = Promise.resolve();
  #wake: () => void = () => undefined;

  constructor(
    private readonly db: Db,
    private readonly events: Events,
    private readonly logger: Logger,
    private readonly redactor: Redactor,
    timings: Partial<JobTimings> = {},
    private readonly concurrency = 4,
  ) {
    this.#timings = { ...defaultTimings, ...timings };
  }

  define<T extends z.ZodType>(definition: JobDefinition<T>): void {
    this.#definitions.set(definition.type, definition);
  }

  async enqueue(type: string, payload: unknown, options: EnqueueOptions = {}): Promise<Job> {
    const definition = this.#definitions.get(type);
    if (!definition) throw new Error(`Unknown job type ${type}`);
    const now = Date.now();
    const row: Row<'jobs'> = {
      id: newId(),
      type,
      payload: JSON.stringify(definition.payload.parse(payload)),
      state: 'queued',
      resource: options.resource ?? null,
      attempts: 0,
      max_attempts: definition.maxAttempts,
      progress: 0,
      message: null,
      error: null,
      schedule_id: options.scheduleId ?? null,
      worker_id: null,
      lease_until: null,
      created_at: now,
      run_at: options.runAt ?? now,
      started_at: null,
      finished_at: null,
    };
    await this.db.insertInto('jobs').values(row).execute();
    const job = toJob(row);
    this.events.emit('job', job);
    this.#wake();
    return job;
  }

  async list(limit: number, cursor?: string, state?: Job['state']): Promise<Page<Job>> {
    let query = this.db.selectFrom('jobs').selectAll();
    if (cursor !== undefined) query = query.where('id', '<', cursor);
    if (state) query = query.where('state', '=', state);
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    const items = rows.slice(0, limit).map(toJob);
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  /** The latest jobs about one thing, newest first. */
  async ofResource(resource: string, limit: number): Promise<Job[]> {
    const rows = await this.db
      .selectFrom('jobs')
      .selectAll()
      .where('resource', '=', resource)
      .orderBy('id', 'desc')
      .limit(limit)
      .execute();
    return rows.map(toJob);
  }

  async get(id: string): Promise<Job> {
    const row = await this.db
      .selectFrom('jobs')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound('Job');
    return toJob(row);
  }

  async cancel(id: string): Promise<Job> {
    const cancelled = await this.#update(id, 'queued', {
      state: 'cancelled',
      finished_at: Date.now(),
    });
    if (cancelled) return cancelled;
    const running = this.#running.get(id);
    if (running) {
      running.cancelled = true;
      running.controller.abort(new JobCancelled());
      await running.done;
      return this.get(id);
    }
    await this.get(id);
    throw conflict('job_not_active', 'This job is not waiting or running');
  }

  /** Runs a failed or cancelled job again. Finished steps are kept. */
  async retry(id: string): Promise<Job> {
    const fields = {
      state: 'queued' as const,
      attempts: 0,
      progress: 0,
      error: null,
      message: null,
      run_at: Date.now(),
      finished_at: null,
    };
    const job =
      (await this.#update(id, 'failed', fields)) ?? (await this.#update(id, 'cancelled', fields));
    if (!job) {
      await this.get(id);
      throw conflict('job_not_failed', 'Only failed or cancelled jobs can be retried');
    }
    this.#wake();
    return job;
  }

  /** Creates a built-in schedule, or changes it if this version uses another time. */
  async schedule(id: string, type: string, cron: string): Promise<void> {
    const existing = await this.db
      .selectFrom('schedules')
      .select('cron')
      .where('id', '=', id)
      .executeTakeFirst();
    if (existing?.cron === cron) return;
    const row = { cron, next_run_at: nextRun(cron) };
    await this.db
      .insertInto('schedules')
      .values({ id, job_type: type, payload: '{}', enabled: 1, ...row })
      .onConflict((c) => c.column('id').doUpdateSet(row))
      .execute();
  }

  start(): void {
    if (this.#stop) return;
    this.#stop = new AbortController();
    this.#loop = this.#run(this.#stop.signal);
  }

  /** Stops taking jobs, then puts running ones back in the queue. */
  async stop(): Promise<void> {
    this.#stop?.abort();
    this.#stop = null;
    this.#wake();
    await this.#loop;
    const running = [...this.#running.values()];
    for (const job of running) job.controller.abort(new Error('The manager is stopping'));
    const timer = new AbortController();
    await Promise.race([
      Promise.all(running.map((job) => job.done)),
      delay(10_000, undefined, { signal: timer.signal }).catch(() => undefined),
    ]);
    timer.abort();
  }

  async #run(signal: AbortSignal): Promise<void> {
    const stopped = () => signal.aborted;
    while (!stopped()) {
      const woken = new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      try {
        await this.#recover();
        await this.#runSchedules();
        while (this.#running.size < this.concurrency) {
          const row = await this.#claim();
          if (!row) break;
          this.#begin(row);
        }
      } catch (error) {
        this.logger.error({ err: error }, 'Job scheduler error');
      }
      if (stopped()) return;
      const timer = new AbortController();
      await Promise.race([
        woken,
        delay(this.#timings.pollMs, undefined, { signal: timer.signal }).catch(() => undefined),
      ]);
      timer.abort();
    }
  }

  /** Takes over jobs whose worker stopped renewing its lease, for example after a crash. */
  async #recover(): Promise<void> {
    const now = Date.now();
    const rows = await this.db
      .selectFrom('jobs')
      .selectAll()
      .where('state', '=', 'running')
      .where('lease_until', '<', now)
      .execute();
    for (const row of rows) {
      if (this.#running.has(row.id)) continue;
      const exhausted = row.attempts >= row.max_attempts;
      const next: Partial<Row<'jobs'>> = exhausted
        ? {
            state: 'failed',
            error: 'Interrupted, and no attempts are left',
            finished_at: now,
          }
        : { state: 'queued', run_at: now };
      await this.#update(
        row.id,
        'running',
        { ...next, worker_id: null, lease_until: null },
        row.worker_id,
      );
      this.logger.warn({ jobId: row.id, type: row.type, exhausted }, 'Recovered interrupted job');
    }
  }

  async #runSchedules(): Promise<void> {
    const due = await this.db
      .selectFrom('schedules')
      .selectAll()
      .where('enabled', '=', 1)
      .where('next_run_at', '<=', Date.now())
      .execute();
    for (const schedule of due) {
      const moved = await this.db
        .updateTable('schedules')
        .set({ next_run_at: nextRun(schedule.cron) })
        .where('id', '=', schedule.id)
        .where('next_run_at', '=', schedule.next_run_at)
        .executeTakeFirst();
      if (moved.numUpdatedRows === 0n) continue;
      const active = await this.db
        .selectFrom('jobs')
        .select('id')
        .where('schedule_id', '=', schedule.id)
        .where('state', 'in', ['queued', 'running'])
        .executeTakeFirst();
      if (!active) {
        await this.enqueue(schedule.job_type, JSON.parse(schedule.payload), {
          scheduleId: schedule.id,
        });
      }
    }
  }

  async #claim(): Promise<Row<'jobs'> | null> {
    const now = Date.now();
    const candidates = await this.db
      .selectFrom('jobs')
      .selectAll()
      .where('state', '=', 'queued')
      .where('run_at', '<=', now)
      .where((eb) =>
        eb.or([
          eb('resource', 'is', null),
          eb.not(
            eb.exists(
              eb
                .selectFrom('jobs as other')
                .select('other.id')
                .whereRef('other.resource', '=', 'jobs.resource')
                .where('other.state', '=', 'running'),
            ),
          ),
        ]),
      )
      .orderBy('run_at')
      .orderBy('id')
      .limit(5)
      .execute();
    for (const row of candidates) {
      const claim = {
        state: 'running' as const,
        attempts: row.attempts + 1,
        worker_id: this.#workerId,
        lease_until: now + this.#timings.leaseMs,
        started_at: now,
        error: null,
      };
      try {
        if (await this.#update(row.id, 'queued', claim)) return { ...row, ...claim };
      } catch (error) {
        // Another worker started a job for the same resource first.
        if (!isUniqueViolation(error)) throw error;
      }
    }
    return null;
  }

  #begin(row: Row<'jobs'>): void {
    const controller = new AbortController();
    this.#running.set(row.id, {
      controller,
      cancelled: false,
      // Starts in a later microtask, after the entry is in the map.
      done: Promise.resolve()
        .then(() => this.#execute(row, controller.signal))
        .catch((error: unknown) => {
          this.logger.error({ err: error, jobId: row.id }, 'Could not store job result');
        })
        .finally(() => {
          this.#running.delete(row.id);
          this.#wake();
        }),
    });
  }

  async #renewLease(jobId: string): Promise<void> {
    try {
      const fields = { lease_until: Date.now() + this.#timings.leaseMs };
      const job = await this.#update(jobId, 'running', fields, this.#workerId, false);
      if (!job) this.#running.get(jobId)?.controller.abort(new Error('Lease lost'));
    } catch (error) {
      this.logger.error({ err: error, jobId }, 'Could not renew job lease');
    }
  }

  async #execute(row: Row<'jobs'>, signal: AbortSignal): Promise<void> {
    const lease = setInterval(() => void this.#renewLease(row.id), this.#timings.leaseMs / 3);
    const context: JobContext = {
      jobId: row.id,
      signal,
      step: (name, action) => this.#step(row.id, signal, name, action),
      progress: async (percent, message) => {
        signal.throwIfAborted();
        const progress = Math.max(0, Math.min(100, Math.round(percent)));
        const text = message === undefined ? {} : { message: this.redactor.text(message) };
        await this.#update(row.id, 'running', { progress, ...text }, this.#workerId);
      },
    };

    let outcome: Partial<Row<'jobs'>>;
    try {
      const definition = this.#definitions.get(row.type);
      if (!definition) throw new PermanentJobError(`Unknown job type ${row.type}`);
      await definition.run(context, definition.payload.parse(JSON.parse(row.payload)));
      outcome = { state: 'succeeded', progress: 100, finished_at: Date.now() };
    } catch (error) {
      outcome = this.#failure(row, signal, error);
    } finally {
      clearInterval(lease);
    }
    await this.#update(
      row.id,
      'running',
      { ...outcome, worker_id: null, lease_until: null },
      this.#workerId,
    );
  }

  #failure(row: Row<'jobs'>, signal: AbortSignal, error: unknown): Partial<Row<'jobs'>> {
    const now = Date.now();
    if (signal.aborted) {
      return this.#running.get(row.id)?.cancelled
        ? { state: 'cancelled', finished_at: now }
        : // Stopping is not the job's fault, so the attempt does not count.
          { state: 'queued', run_at: now, attempts: row.attempts - 1 };
    }
    const message = this.redactor.text(error instanceof Error ? error.message : String(error));
    this.logger.warn({ err: error, jobId: row.id, type: row.type }, 'Job failed');
    if (error instanceof PermanentJobError || row.attempts >= row.max_attempts) {
      return { state: 'failed', error: message, finished_at: now };
    }
    const backoff = Math.min(this.#timings.retryBaseMs * 2 ** (row.attempts - 1), MAX_RETRY_MS);
    return {
      state: 'queued',
      error: message,
      run_at: now + Math.round(backoff * (0.8 + Math.random() * 0.4)),
    };
  }

  async #step<T>(
    jobId: string,
    signal: AbortSignal,
    name: string,
    action: () => Promise<T>,
  ): Promise<T> {
    const stored = await this.db
      .selectFrom('job_steps')
      .select('result')
      .where('job_id', '=', jobId)
      .where('name', '=', name)
      .executeTakeFirst();
    if (stored) return JSON.parse(stored.result) as T;
    signal.throwIfAborted();
    const result = await action();
    await this.db
      .insertInto('job_steps')
      .values({
        job_id: jobId,
        name,
        result: JSON.stringify(result ?? null),
        finished_at: Date.now(),
      })
      .execute();
    return result;
  }

  /** Changes a job only if it is still in the expected state, and returns it if so. */
  async #update(
    id: string,
    from: Job['state'],
    fields: Partial<Row<'jobs'>>,
    workerId?: string | null,
    announce = true,
  ): Promise<Job | null> {
    let query = this.db
      .updateTable('jobs')
      .set(fields)
      .where('id', '=', id)
      .where('state', '=', from);
    if (workerId !== undefined) {
      query = query.where('worker_id', workerId === null ? 'is' : '=', workerId);
    }
    const row = await query.returningAll().executeTakeFirst();
    if (!row) return null;
    const job = toJob(row);
    if (announce) this.events.emit('job', job);
    return job;
  }
}
