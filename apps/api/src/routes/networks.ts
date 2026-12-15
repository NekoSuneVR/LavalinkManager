import {
  hostNetworkSchema,
  managedNetworkSchema,
  portRangeSchema,
  saveAddressSchema,
  saveNetworkSchema,
  saveReservationSchema,
  socketText,
} from '@lavalink-manager/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { notFound } from '../errors.js';
import { actorOf, principalOf } from '../plugins/auth.js';
import { can } from '../services/access.js';
import { idParams, noContent } from './common.js';

const itemParams = idParams.extend({ itemId: z.string().min(1).max(64) });

/** Addresses, ports and Docker networks of one host. */
export function networkRoutes(app: App, context: Context): void {
  const { db, audit, hosts, networks } = context;
  const tags = ['Networking'];
  const read = { permission: 'hosts.read', scope: 'host' } as const;
  const manage = { permission: 'network.manage', scope: 'host' } as const;
  const hostTarget = ({ id, name }: { id: string; name: string }) => ({ type: 'host', id, name });

  const describe = async (request: FastifyRequest, hostId: string) => {
    const principal = principalOf(request);
    return networks.describe(await hosts.get(hostId), (instanceId) =>
      can(principal, 'instances.read', { hostId, instanceId }),
    );
  };

  app.get(
    '/hosts/:id/network',
    {
      config: read,
      schema: {
        tags,
        summary: 'Addresses and ports of a host',
        params: idParams,
        response: { 200: hostNetworkSchema },
      },
    },
    (request) => describe(request, request.params.id),
  );

  app.post(
    '/hosts/:id/addresses',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Note an address that the host cannot know, such as one behind NAT',
        params: idParams,
        body: saveAddressSchema,
        response: { 200: hostNetworkSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        const host = await hosts.get(id, trx);
        await networks.addAddress(trx, id, request.body);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.address-added',
          target: hostTarget(host),
          details: request.body,
        });
      });
      return describe(request, id);
    },
  );

  app.delete(
    '/hosts/:id/addresses/:itemId',
    { config: manage, schema: { tags, params: itemParams, response: { 204: noContent } } },
    async (request, reply) => {
      const { id, itemId } = request.params;
      await db.transaction().execute(async (trx) => {
        const host = await hosts.get(id, trx);
        const { address, kind } = await networks.removeAddress(trx, id, itemId);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.address-removed',
          target: hostTarget(host),
          details: { address, kind },
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.put(
    '/hosts/:id/port-range',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Ports that the manager may choose from. Existing instances keep theirs.',
        params: idParams,
        body: portRangeSchema,
        response: { 200: hostNetworkSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        const host = await hosts.get(id, trx);
        await networks.setRange(trx, id, request.body);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.port-range-changed',
          target: hostTarget(host),
          details: request.body,
        });
      });
      return describe(request, id);
    },
  );

  app.post(
    '/hosts/:id/reservations',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Keep a port free for something else',
        params: idParams,
        body: saveReservationSchema,
        response: { 200: hostNetworkSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        const host = await hosts.get(id, trx);
        await networks.reserve(trx, id, request.body);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.port-reserved',
          target: hostTarget(host),
          details: request.body,
        });
      });
      return describe(request, id);
    },
  );

  app.delete(
    '/hosts/:id/reservations/:itemId',
    { config: manage, schema: { tags, params: itemParams, response: { 204: noContent } } },
    async (request, reply) => {
      const { id, itemId } = request.params;
      await db.transaction().execute(async (trx) => {
        const host = await hosts.get(id, trx);
        const { address, port } = await networks.dropReservation(trx, id, itemId);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'host.port-released',
          target: hostTarget(host),
          details: { port: socketText(address, port) },
        });
      });
      return reply.code(204).send(null);
    },
  );

  const listNetworks = (request: FastifyRequest, hostId: string) => {
    const principal = principalOf(request);
    return networks.networks(hostId, (instanceId) =>
      can(principal, 'instances.read', { hostId, instanceId }),
    );
  };

  app.get(
    '/hosts/:id/networks',
    {
      config: read,
      schema: {
        tags,
        summary: 'Docker networks that the manager created',
        params: idParams,
        response: { 200: z.array(managedNetworkSchema) },
      },
    },
    async (request) => {
      await hosts.get(request.params.id);
      return listNetworks(request, request.params.id);
    },
  );

  app.post(
    '/hosts/:id/networks',
    {
      config: manage,
      schema: {
        tags,
        params: idParams,
        body: saveNetworkSchema,
        response: { 201: managedNetworkSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const networkId = await db
        .transaction()
        .execute(async (trx) =>
          networks.prepareNetwork(trx, await hosts.get(id, trx), request.body),
        );
      await networks.createNetwork(id, networkId);
      const host = await hosts.get(id);
      await audit.record(db, {
        actor: actorOf(request),
        action: 'network.created',
        target: { type: 'network', id: networkId, name: request.body.name },
        details: { host: host.name, subnet: request.body.subnet },
      });
      const created = (await listNetworks(request, id)).find((item) => item.id === networkId);
      if (!created) throw notFound('Network');
      return reply.code(201).send(created);
    },
  );

  app.delete(
    '/hosts/:id/networks/:itemId',
    { config: manage, schema: { tags, params: itemParams, response: { 204: noContent } } },
    async (request, reply) => {
      const { id, itemId } = request.params;
      const { name } = await networks.network(id, itemId);
      const host = await hosts.get(id);
      await networks.removeNetwork(id, itemId);
      await audit.record(db, {
        actor: actorOf(request),
        action: 'network.deleted',
        target: { type: 'network', id: itemId, name },
        details: { host: host.name },
      });
      return reply.code(204).send(null);
    },
  );
}
