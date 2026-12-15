import {
  createdHostSchema,
  enrolmentSchema,
  hostSchema,
  resourcesSchema,
  saveHostSchema,
} from '@lavalink-manager/shared';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { actorOf, principalOf } from '../plugins/auth.js';
import { can } from '../services/access.js';
import { idParams, noContent } from './common.js';

export function hostRoutes(app: App, context: Context): void {
  const { db, audit, access, agents, hosts, events } = context;
  const tags = ['Docker hosts'];
  const read = { permission: 'hosts.read', scope: 'host' } as const;
  const manage = { permission: 'hosts.manage', scope: 'host' } as const;
  const target = (host: { id: string; name: string }) => ({
    type: 'host',
    id: host.id,
    name: host.name,
  });

  app.get(
    '/hosts',
    {
      config: { permission: 'hosts.read', scope: 'any' },
      schema: {
        tags,
        summary: 'Every host you may see',
        response: { 200: z.array(hostSchema) },
      },
    },
    async (request) => {
      const principal = principalOf(request);
      const all = await hosts.list();
      return all.filter((host) => can(principal, 'hosts.read', { hostId: host.id }));
    },
  );

  app.post(
    '/hosts',
    {
      config: { permission: 'hosts.manage', fresh: true },
      schema: {
        tags,
        summary: 'Add a host, and get the token for its agent',
        body: saveHostSchema,
        response: { 201: createdHostSchema },
      },
    },
    async (request, reply) => {
      const created = await db.transaction().execute(async (trx) => {
        const id = await hosts.create(trx, request.body.name);
        const enrolment = await hosts.createToken(trx, id);
        const host = await hosts.get(id, trx);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.created',
          target: target(host),
        });
        return { host, enrolment };
      });
      events.emit('host', { id: created.host.id, state: created.host.state });
      return reply.code(201).send(created);
    },
  );

  app.get(
    '/hosts/:id',
    { config: read, schema: { tags, params: idParams, response: { 200: hostSchema } } },
    (request) => hosts.get(request.params.id),
  );

  app.patch(
    '/hosts/:id',
    {
      config: manage,
      schema: { tags, params: idParams, body: saveHostSchema, response: { 200: hostSchema } },
    },
    async (request) => {
      const { id } = request.params;
      const host = await db.transaction().execute(async (trx) => {
        const before = await hosts.get(id, trx);
        await hosts.rename(trx, id, request.body.name);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.renamed',
          target: target(before),
          details: { newName: request.body.name },
        });
        return hosts.get(id, trx);
      });
      events.emit('host', { id, state: host.state });
      return host;
    },
  );

  app.delete(
    '/hosts/:id',
    {
      config: { ...manage, fresh: true },
      schema: {
        tags,
        summary: 'Forget a host. Its containers are left as they are.',
        params: idParams,
        response: { 204: noContent },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        await access.lockRoles(trx);
        const host = await hosts.get(id, trx);
        await hosts.remove(trx, id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.deleted',
          target: target(host),
        });
      });
      hosts.shutOut(id);
      // First, so that people who could only see this host still hear about it.
      events.emit('host', { id, state: null });
      events.emit('accessChanged');
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/hosts/:id/enrolment',
    {
      config: { ...manage, fresh: true },
      schema: {
        tags,
        summary: 'Get a new token. An agent that uses it takes the place of the present one.',
        params: idParams,
        response: { 200: enrolmentSchema },
      },
    },
    (request) =>
      db.transaction().execute(async (trx) => {
        const host = await hosts.get(request.params.id, trx);
        const enrolment = await hosts.createToken(trx, host.id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.token-created',
          target: target(host),
        });
        return enrolment;
      }),
  );

  app.post(
    '/hosts/:id/revoke',
    {
      config: { ...manage, fresh: true },
      schema: {
        tags,
        summary: 'Shut out the agent of a host',
        params: idParams,
        response: { 200: hostSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        const host = await hosts.get(id, trx);
        await hosts.revoke(trx, id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.agent-revoked',
          target: target(host),
          details: { agentId: host.agent?.id ?? null },
        });
      });
      hosts.shutOut(id);
      const host = await hosts.get(id);
      events.emit('host', { id, state: host.state });
      return host;
    },
  );

  app.post(
    '/hosts/:id/refresh',
    {
      config: read,
      schema: {
        tags,
        summary: 'Ask the agent for a new report now',
        params: idParams,
        response: { 200: hostSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      await hosts.get(id);
      await agents.run(id, 'host.report', {}, { timeoutMs: 15_000 });
      return hosts.get(id);
    },
  );

  app.get(
    '/hosts/:id/resources',
    {
      config: read,
      schema: {
        tags,
        summary: 'Containers, networks and volumes on the host at this moment',
        params: idParams,
        response: { 200: resourcesSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      await hosts.get(id);
      return agents.run(id, 'resources.list', {}, { timeoutMs: 15_000 });
    },
  );
}
