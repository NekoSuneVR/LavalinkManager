import { Readable } from 'node:stream';

import {
  auditEntrySchema,
  auditExportSchema,
  auditFilterSchema,
  pageOf,
  pageQuerySchema,
} from '@lavalink-manager/shared';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { actorOf } from '../plugins/auth.js';

export function auditRoutes(app: App, { db, audit }: Context): void {
  const tags = ['Audit log'];
  const config = { permission: 'audit.read' } as const;

  app.get(
    '/audit',
    {
      config,
      schema: {
        tags,
        querystring: pageQuerySchema.extend(auditFilterSchema.shape),
        response: { 200: pageOf(auditEntrySchema) },
      },
    },
    (request) => {
      const { cursor, limit, ...filter } = request.query;
      return audit.list(filter, limit, cursor);
    },
  );

  app.get(
    '/audit/export',
    { config, schema: { tags, querystring: auditExportSchema } },
    async (request, reply) => {
      const { format, ...filter } = request.query;
      await audit.record(db, {
        actor: actorOf(request),
        action: 'audit.exported',
        details: { format, filter },
      });
      const date = new Date().toISOString().slice(0, 10);
      return reply
        .type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="audit-${date}.${format}"`)
        .send(Readable.from(audit.export(filter, format)));
    },
  );
}
