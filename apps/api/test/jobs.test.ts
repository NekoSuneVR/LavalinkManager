import { Redactor } from '@lavalink-manager/crypto';
import { type Db, newId } from '@lavalink-manager/db';
import type { Job } from '@lavalink-manager/shared';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { Events } from '../src/events.js';
import { type JobContext, type JobTimings, Jobs, PermanentJobError } from '../src/services/jobs.js';
import { pruneJob } from '../src/services/prune.js';
import { Settings } from '../src/services/settings.js';
import { databaseKinds, testDatabase, waitFor } from './helpers.js';

const DAY = 86_400_000;

describe.each(databaseKinds)('jobs on %s', (kind) => {
  let db: Db;
  let workers: Jobs[] = [];

  beforeAll(async () => {
    ({ db } = await testDatabase(kind));
  });
  beforeEach(async () => {
    workers = [];
    await db.deleteFrom('jobs').execute();
    await db.deleteFrom('schedules').execute();
  });
  afterEach(() => Promise.all(workers.map((worker) => worker.stop())));
  afterAll(() => db.destroy());

  const worker = (
    run: (context: JobContext, payload: { n: number }) => Promise<void>,
    timings: Partial<JobTimings> = {},
  ) => {
    const jobs = new Jobs(db, new Events(), pino({ level: 'silent' }), new Redactor(), {
      pollMs: 10,
      leaseMs: 2000,
      retryBaseMs: 10,
      ...timings,
    });
    jobs.define({ type: 'test', payload: z.object({ n: z.number() }), maxAttempts: 3, run });
    workers.push(jobs);
    return jobs;
  };
  const finished = async (jobs: Jobs, id: string): Promise<Job> => {
    await waitFor(async () => !['queued', 'running'].includes((await jobs.get(id)).state));
    return jobs.get(id);
  };

  it('runs a job and stores its progress', async () => {
    const seen: number[] = [];
    const jobs = worker(async ({ progress }, { n }) => {
      seen.push(n);
      await progress(50, 'Half way, token=abc123');
    });
    jobs.start();
    const job = await finished(jobs, (await jobs.enqueue('test', { n: 7 })).id);
    expect(job).toMatchObject({ state: 'succeeded', progress: 100, attempts: 1 });
    expect(job.message).not.toContain('abc123');
    expect(seen).toEqual([7]);
  });

  it('retries with a limit, but not after a permanent error', async () => {
    let runs = 0;
    const jobs = worker((_context, { n }) => {
      runs += 1;
      return Promise.reject(n === 1 ? new PermanentJobError('no') : new Error('password=hunter2'));
    });
    jobs.start();
    const job = await finished(jobs, (await jobs.enqueue('test', { n: 0 })).id);
    expect(job).toMatchObject({ state: 'failed', attempts: 3 });
    expect(job.error).not.toContain('hunter2');
    expect(runs).toBe(3);
    const permanent = await finished(jobs, (await jobs.enqueue('test', { n: 1 })).id);
    expect(permanent).toMatchObject({ state: 'failed', attempts: 1, error: 'no' });
  });

  it('runs one job per resource at a time, and others side by side', async () => {
    const active = new Map<number, number>();
    let most = 0;
    let together = 0;
    const run = async (_context: JobContext, { n }: { n: number }) => {
      active.set(n, (active.get(n) ?? 0) + 1);
      most = Math.max(most, active.get(n) ?? 0);
      together = Math.max(
        together,
        [...active.values()].reduce((a, b) => a + b, 0),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      active.set(n, (active.get(n) ?? 0) - 1);
    };
    // Two workers compete, as during an update where the old one has not stopped yet.
    const [first, second] = [worker(run), worker(run)];
    const ids: string[] = [];
    for (const n of [1, 1, 1, 2, 2]) {
      ids.push((await first.enqueue('test', { n }, { resource: `instance:${n}` })).id);
    }
    first.start();
    second.start();
    const done = await Promise.all(ids.map((id) => finished(first, id)));
    expect(done.every((job) => job.state === 'succeeded' && job.attempts === 1)).toBe(true);
    expect(most).toBe(1);
    expect(together).toBeGreaterThan(1);
  });

  it('resumes after a crash without repeating finished steps', async () => {
    const steps: string[] = [];
    const jobs = worker(async ({ step }) => {
      const value = await step('download', () => {
        steps.push('download');
        return Promise.resolve({ digest: 'sha256:1' });
      });
      await step('apply', () => {
        steps.push(`apply ${value.digest}`);
        return Promise.resolve();
      });
    });
    // State left by a worker that died after its first step.
    const job = await jobs.enqueue('test', { n: 1 });
    await db
      .updateTable('jobs')
      .set({ state: 'running', worker_id: newId(), lease_until: Date.now() - 1, attempts: 1 })
      .where('id', '=', job.id)
      .execute();
    await db
      .insertInto('job_steps')
      .values({
        job_id: job.id,
        name: 'download',
        result: JSON.stringify({ digest: 'sha256:0' }),
        finished_at: Date.now(),
      })
      .execute();
    jobs.start();
    expect(await finished(jobs, job.id)).toMatchObject({ state: 'succeeded', attempts: 2 });
    expect(steps).toEqual(['apply sha256:0']);
  });

  it('gives up on a job that keeps crashing the manager', async () => {
    const jobs = worker(() => Promise.resolve());
    const job = await jobs.enqueue('test', { n: 1 });
    await db
      .updateTable('jobs')
      .set({ state: 'running', worker_id: newId(), lease_until: Date.now() - 1, attempts: 3 })
      .where('id', '=', job.id)
      .execute();
    jobs.start();
    expect(await finished(jobs, job.id)).toMatchObject({ state: 'failed' });
  });

  it('keeps the lease of a long job', async () => {
    let runs = 0;
    const slow = () => {
      runs += 1;
      return new Promise<void>((resolve) => setTimeout(resolve, 2500));
    };
    const timings = { leaseMs: 1000 };
    const [first, second] = [worker(slow, timings), worker(slow, timings)];
    first.start();
    second.start();
    const job = await finished(first, (await first.enqueue('test', { n: 1 })).id);
    expect(job).toMatchObject({ state: 'succeeded', attempts: 1 });
    expect(runs).toBe(1);
  });

  const untilAborted = ({ signal }: JobContext) =>
    new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        reject(signal.reason as Error);
      });
    });

  it('cancels waiting and running jobs, and can retry them', async () => {
    const jobs = worker(untilAborted);
    const waiting = await jobs.enqueue('test', { n: 1 }, { runAt: Date.now() + DAY });
    expect((await jobs.cancel(waiting.id)).state).toBe('cancelled');
    jobs.start();
    const running = await jobs.enqueue('test', { n: 1 });
    await waitFor(async () => (await jobs.get(running.id)).state === 'running');
    expect((await jobs.cancel(running.id)).state).toBe('cancelled');
    await expect(jobs.cancel(running.id)).rejects.toMatchObject({ code: 'job_not_active' });
    expect((await jobs.retry(running.id)).attempts).toBe(0);
  });

  it('puts a running job back when the manager stops', async () => {
    const jobs = worker(untilAborted);
    jobs.start();
    const job = await jobs.enqueue('test', { n: 1 });
    await waitFor(async () => (await jobs.get(job.id)).state === 'running');
    await jobs.stop();
    expect(await jobs.get(job.id)).toMatchObject({ state: 'queued', attempts: 0 });
  });

  it('runs schedules that became due while it was stopped', async () => {
    const jobs = worker(() => Promise.resolve());
    jobs.define({
      type: 'nightly',
      payload: z.object({}),
      maxAttempts: 1,
      run: () => Promise.resolve(),
    });
    await jobs.schedule('nightly', 'nightly', '0 3 * * *');
    await db.updateTable('schedules').set({ next_run_at: 1 }).execute();
    jobs.start();
    await waitFor(async () => (await jobs.list(10)).items[0]?.state === 'succeeded');
    expect((await jobs.list(10)).items).toHaveLength(1);
    const schedule = await db.selectFrom('schedules').selectAll().executeTakeFirstOrThrow();
    expect(schedule.next_run_at).toBeGreaterThan(Date.now());
  });

  it('deletes only records older than the chosen retention', async () => {
    const settings = new Settings(db);
    await settings.set(db, 'retention', { auditDays: 10, jobDays: 10 });
    const jobs = worker(() => Promise.resolve());
    jobs.define(pruneJob(db, settings));
    const now = Date.now();
    const entry = (age: number) => ({
      id: newId(),
      at: now - age * DAY,
      actor_type: 'system' as const,
      actor_id: null,
      actor_name: 'System',
      action: 'test',
      target_type: null,
      target_id: null,
      target_name: null,
      result: 'success' as const,
      ip: null,
      details: '{}',
    });
    // More than one batch.
    for (let i = 0; i < 12; i += 1) {
      await db
        .insertInto('audit_log')
        .values(Array.from({ length: 100 }, () => entry(11)))
        .execute();
    }
    await db.insertInto('audit_log').values(entry(9)).execute();
    const old = await jobs.enqueue('test', { n: 1 });
    await db
      .updateTable('jobs')
      .set({ state: 'succeeded', finished_at: now - 11 * DAY })
      .where('id', '=', old.id)
      .execute();

    jobs.start();
    const prune = await finished(jobs, (await jobs.enqueue('system.prune', {})).id);
    expect(prune.message).toContain('Deleted 1200 audit entries, 1 jobs');
    expect(await db.selectFrom('audit_log').select('id').execute()).toHaveLength(1);
    await expect(jobs.get(old.id)).rejects.toMatchObject({ code: 'not_found' });
  });
});
