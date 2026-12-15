import { jobFilterSchema, jobSchema, pageOf, startJobSchema } from '@lavalink-manager/shared';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { actorOf } from '../plugins/auth.js';
import { idParams } from './common.js';

export function jobRoutes(app: App, { db, audit, jobs }: Context): void {
  const tags = ['Jobs'];
  const read = { permission: 'jobs.read' } as const;
  const manage = { permission: 'jobs.manage' } as const;

  app.get(
    '/jobs',
    {
      config: read,
      schema: { tags, querystring: jobFilterSchema, response: { 200: pageOf(jobSchema) } },
    },
    ({ query }) => jobs.list(query.limit, query.cursor, query.state),
  );

  app.get(
    '/jobs/:id',
    { config: read, schema: { tags, params: idParams, response: { 200: jobSchema } } },
    (request) => jobs.get(request.params.id),
  );

  app.post(
    '/jobs',
    {
      config: { ...manage, idempotent: true },
      schema: { tags, body: startJobSchema, response: { 202: jobSchema } },
    },
    async (request, reply) => {
      const job = await jobs.enqueue(request.body.type, {});
      await audit.record(db, {
        actor: actorOf(request),
        action: 'job.started',
        target: { type: 'job', id: job.id, name: job.type },
      });
      return reply.code(202).send(job);
    },
  );

  for (const action of ['cancel', 'retry'] as const) {
    app.post(
      `/jobs/:id/${action}`,
      { config: manage, schema: { tags, params: idParams, response: { 200: jobSchema } } },
      async (request) => {
        const job = await jobs[action](request.params.id);
        await audit.record(db, {
          actor: actorOf(request),
          action: action === 'cancel' ? 'job.cancelled' : 'job.retried',
          target: { type: 'job', id: job.id, name: job.type },
        });
        return job;
      },
    );
  }
}
