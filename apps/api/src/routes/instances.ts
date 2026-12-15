import { isDeepStrictEqual } from 'node:util';

import type { Db } from '@lavalink-manager/db';
import {
  changeInstancePasswordSchema,
  changeInstanceSchema,
  checkInstanceSchema,
  cloneInstanceSchema,
  connectivitySchema,
  type CreateInstance,
  createInstanceSchema,
  deleteInstanceQuerySchema,
  exposureOf,
  groupSchema,
  importInstanceSchema,
  type Instance,
  instanceActionSchema,
  instanceCheckSchema,
  instanceExportSchema,
  instancePasswordSchema,
  type InstanceRun,
  instanceSchema,
  instanceStatusSchema,
  isExposed,
  jobSchema,
  saveGroupSchema,
  updateInstanceSchema,
} from '@lavalink-manager/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { conflict, forbidden, notFound } from '../errors.js';
import { actorOf, principalOf } from '../plugins/auth.js';
import { can, type Principal } from '../services/access.js';
import { testConnectivity } from '../services/connectivity.js';
import { copyOf, exportOf, importedRun } from '../services/instance-copies.js';
import { idParams, noContent } from './common.js';

/** An import can hold long settings, but never anything close to this. */
const IMPORT_BYTES = 1024 * 1024;

const refOf = ({ id, host }: Pick<Instance, 'id' | 'host'>) => ({
  hostId: host.id,
  instanceId: id,
});

/** What can open a server to others. Compared, so that people can still change the rest. */
const networkPart = ({ settings, bindings }: InstanceRun) => ({
  network: settings.network,
  labels: settings.labels,
  bindings: bindings.map(({ address, port, containerPort, protocol }) => ({
    address,
    port,
    containerPort,
    protocol,
  })),
});

/** Without the right for networks, an instance can only be reached from its own host. */
function assertMaySetNetwork(
  principal: Principal,
  ref: { readonly hostId: string; readonly instanceId?: string },
  wanted: InstanceRun,
  before: InstanceRun | null,
): void {
  if (can(principal, 'network.manage', ref)) return;
  if (before && isDeepStrictEqual(networkPart(before), networkPart(wanted))) return;
  const { network, labels, bindings } = networkPart(wanted);
  const isPlain =
    network.mode === 'bridge' &&
    network.dns.length === 0 &&
    labels.length === 0 &&
    bindings.every(({ address }) => exposureOf(address) === 'local');
  if (!isPlain) {
    throw forbidden('You may not change addresses, networks or labels. Ask an administrator.');
  }
}

export function instanceRoutes(app: App, context: Context): void {
  const { db, audit, hosts, instances, lifecycle, events, jobs, networks } = context;
  const tags = ['Instances'];
  const read = { permission: 'instances.read', scope: 'instance' } as const;
  const operate = { permission: 'instances.operate', scope: 'instance' } as const;
  const manage = { permission: 'instances.manage', scope: 'instance' } as const;
  const target = ({ id, name }: { id: string; name: string }) => ({ type: 'instance', id, name });

  /** For requests that name a host in the body. Who may not see a host does not learn of it. */
  const assertOnHost = (principal: Principal, hostId: string) => {
    if (can(principal, 'instances.manage', { hostId })) return;
    throw can(principal, 'hosts.read', { hostId }) ? forbidden() : notFound('Host');
  };
  /** During maintenance, only those who may change an instance can start or stop it. */
  const assertMayOperate = (principal: Principal, instance: Instance) => {
    if (!can(principal, 'instances.operate', refOf(instance))) throw forbidden();
    if (instance.maintenance !== null && !can(principal, 'instances.manage', refOf(instance))) {
      throw conflict('maintenance', `This instance is in maintenance: ${instance.maintenance}`);
    }
  };

  const recordExposure = async (
    trx: Db,
    request: FastifyRequest,
    instance: Instance,
    before: readonly string[],
  ) => {
    const addresses = instance.bindings
      .filter(({ address }) => isExposed(address) && !before.includes(address))
      .map(({ address, port }) => ({ address, port }));
    if (addresses.length === 0) return;
    await audit.record(trx, {
      actor: actorOf(request),
      action: 'instance.exposed',
      target: target(instance),
      details: { addresses },
    });
  };

  const create = async (
    request: FastifyRequest,
    input: CreateInstance,
    details: Record<string, unknown> = {},
    /** Does more in the same transaction. */
    andThen: (trx: Db, id: string) => Promise<void> = () => Promise.resolve(),
  ): Promise<Instance> => {
    const id = await db.transaction().execute(async (trx) => {
      const created = await instances.create(trx, input);
      await andThen(trx, created);
      const instance = await instances.get(created, trx);
      await audit.record(trx, {
        actor: actorOf(request),
        action: 'instance.created',
        target: target(instance),
        details: { host: instance.host.name, ...details },
      });
      await recordExposure(trx, request, instance, []);
      return created;
    });
    if (input.start) await lifecycle.enqueue(id, 'start');
    await instances.announce(id);
    return instances.get(id);
  };

  // Reading --------------------------------------------------------------------------------------

  app.get(
    '/instances',
    {
      config: { permission: 'instances.read', scope: 'any' },
      schema: {
        tags,
        summary: 'Every instance you may see',
        response: { 200: z.array(instanceSchema) },
      },
    },
    async (request) => {
      const principal = principalOf(request);
      const all = await instances.list();
      return all.filter((item) => can(principal, 'instances.read', refOf(item)));
    },
  );

  app.get(
    '/instances/:id',
    { config: read, schema: { tags, params: idParams, response: { 200: instanceSchema } } },
    (request) => instances.get(request.params.id),
  );

  app.get(
    '/instances/:id/jobs',
    {
      config: read,
      schema: {
        tags,
        summary: 'What was done with it lately',
        params: idParams,
        response: { 200: z.array(jobSchema) },
      },
    },
    (request) => jobs.ofResource(instances.resource(request.params.id), 30),
  );

  app.get(
    '/instances/:id/status',
    {
      config: read,
      schema: {
        tags,
        summary: 'Ask Lavalink itself how it is doing',
        params: idParams,
        response: { 200: instanceStatusSchema },
      },
    },
    (request) => lifecycle.status(request.params.id),
  );

  // Creating -------------------------------------------------------------------------------------

  app.post(
    '/instances/check',
    {
      config: { permission: 'instances.manage', scope: 'any' },
      schema: {
        tags,
        summary: 'Look for problems before creating or changing an instance',
        body: checkInstanceSchema,
        response: { 200: instanceCheckSchema },
      },
    },
    async (request) => {
      const { hostId, instanceId, ...run } = request.body;
      const principal = principalOf(request);
      if (instanceId === undefined) assertOnHost(principal, hostId);
      else {
        const instance = await instances.get(instanceId);
        const isAllowed = can(principal, 'instances.manage', refOf(instance));
        if (!isAllowed || instance.host.id !== hostId) throw notFound('Instance');
      }
      return instances.check(hostId, instanceId ?? null, run);
    },
  );

  app.post(
    '/instances',
    {
      config: { permission: 'instances.manage', scope: 'any', idempotent: true },
      schema: { tags, body: createInstanceSchema, response: { 201: instanceSchema } },
    },
    async (request, reply) => {
      const principal = principalOf(request);
      const { hostId, start } = request.body;
      assertOnHost(principal, hostId);
      if (start && !can(principal, 'instances.operate', { hostId })) throw forbidden();
      assertMaySetNetwork(principal, { hostId }, request.body, null);
      return reply.code(201).send(await create(request, request.body));
    },
  );

  app.post(
    '/instances/import',
    {
      bodyLimit: IMPORT_BYTES,
      config: { permission: 'instances.manage', scope: 'any', idempotent: true },
      schema: {
        tags,
        summary: 'Create an instance from an exported file. It gets a new password.',
        body: importInstanceSchema,
        response: { 201: instanceSchema },
      },
    },
    async (request, reply) => {
      const { hostId, name, data, confirmExposure, start } = request.body;
      const principal = principalOf(request);
      assertOnHost(principal, hostId);
      if (start && !can(principal, 'instances.operate', { hostId })) throw forbidden();
      const host = await hosts.get(hostId);
      const run = importedRun(data, host);
      // Its ports may be taken here. Then it gets others.
      const { bindings, problems } = await networks.plan(
        db,
        host,
        null,
        run.bindings,
        run.settings,
      );
      const free = problems.length === 0 && bindings.length === run.bindings.length;
      const wanted = {
        ...run,
        bindings: free ? run.bindings : run.bindings.map((item) => ({ ...item, port: null })),
      };
      assertMaySetNetwork(principal, { hostId }, wanted, null);
      const created = await create(
        request,
        {
          ...wanted,
          hostId,
          name,
          description: data.description,
          groupId: null,
          tags: data.tags,
          proxyPassword: null,
          confirmExposure,
          start,
        },
        { importedFrom: data.name },
      );
      return reply.code(201).send(created);
    },
  );

  app.post(
    '/instances/:id/clone',
    {
      config: { ...manage, idempotent: true },
      schema: {
        tags,
        summary: 'Create another instance with the same settings, and its own ports and password',
        params: idParams,
        body: cloneInstanceSchema,
        response: { 201: instanceSchema },
      },
    },
    async (request, reply) => {
      const { name, hostId, start } = request.body;
      const principal = principalOf(request);
      assertOnHost(principal, hostId);
      if (start && !can(principal, 'instances.operate', { hostId })) throw forbidden();
      const original = await instances.get(request.params.id);
      const run = copyOf(original, await hosts.get(hostId));
      assertMaySetNetwork(principal, { hostId }, run, null);
      const created = await create(
        request,
        {
          ...run,
          hostId,
          name,
          description: original.description,
          groupId: original.group?.id ?? null,
          tags: original.tags,
          proxyPassword: await instances.readProxyPassword(original.id),
          confirmExposure: false,
          start,
        },
        { copyOf: original.name },
      );
      return reply.code(201).send(created);
    },
  );

  app.get(
    '/instances/:id/export',
    {
      config: manage,
      schema: {
        tags,
        summary: 'All settings as a file, without passwords',
        params: idParams,
        response: { 200: instanceExportSchema },
      },
    },
    async (request) => exportOf(await instances.get(request.params.id)),
  );

  // Changing -------------------------------------------------------------------------------------

  app.patch(
    '/instances/:id',
    {
      config: manage,
      schema: {
        tags,
        summary:
          'Change its name, notes, group, tags or maintenance. Its container is not touched.',
        params: idParams,
        body: updateInstanceSchema,
        response: { 200: instanceSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        const before = await instances.get(id, trx);
        await instances.update(trx, id, request.body);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'instance.updated',
          target: target(before),
          details: request.body,
        });
      });
      await instances.announce(id);
      return instances.get(id);
    },
  );

  app.put(
    '/instances/:id/settings',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Change how it runs. Used at once with `apply`, and otherwise at the next start.',
        params: idParams,
        body: changeInstanceSchema,
        response: { 200: instanceSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { apply, ...input } = request.body;
      const principal = principalOf(request);
      if (apply) {
        assertMayOperate(principal, await instances.get(id));
        await instances.assertIdle(id);
      }
      await db.transaction().execute(async (trx) => {
        const before = await instances.get(id, trx);
        const bindings = await instances.bindings(id, trx);
        assertMaySetNetwork(principal, refOf(before), input, { ...before, bindings });
        await instances.change(trx, id, input);
        const after = await instances.get(id, trx);
        const changed = (['software', 'settings', 'bindings'] as const).filter(
          (key) => !isDeepStrictEqual(before[key], after[key]),
        );
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'instance.settings-changed',
          target: target(before),
          details: { changed, revision: after.revision },
        });
        await recordExposure(
          trx,
          request,
          after,
          before.bindings.map(({ address }) => address),
        );
      });
      if (apply) await lifecycle.enqueue(id, 'apply');
      await instances.announce(id);
      return instances.get(id);
    },
  );

  app.post(
    '/instances/:id/password/reveal',
    {
      config: { ...manage, fresh: true },
      schema: {
        tags,
        summary: 'Show the password that bots need to connect',
        params: idParams,
        response: { 200: instancePasswordSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      const instance = await instances.row(id);
      const password = await instances.readPassword(id);
      await audit.record(db, {
        actor: actorOf(request),
        action: 'instance.password-viewed',
        target: target(instance),
      });
      return { password };
    },
  );

  app.put(
    '/instances/:id/password',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Change the password. It is used from the next start.',
        params: idParams,
        body: changeInstancePasswordSchema,
        response: { 200: instanceSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        const instance = await instances.row(id, trx);
        await instances.changePassword(trx, id, request.body.password);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'instance.password-changed',
          target: target(instance),
        });
      });
      await instances.announce(id);
      return instances.get(id);
    },
  );

  // Acting ---------------------------------------------------------------------------------------

  app.post(
    '/instances/:id/actions',
    {
      config: { ...operate, idempotent: true },
      schema: {
        tags,
        summary: 'Start, stop or renew it',
        params: idParams,
        body: instanceActionSchema,
        response: { 202: jobSchema },
      },
    },
    async (request, reply) => {
      const { action } = request.body;
      const instance = await instances.get(request.params.id);
      assertMayOperate(principalOf(request), instance);
      const job = await lifecycle.enqueue(instance.id, action);
      await audit.record(db, {
        actor: actorOf(request),
        action: `instance.${action}`,
        target: target(instance),
        details: { jobId: job.id },
      });
      return reply.code(202).send(job);
    },
  );

  app.post(
    '/instances/:id/connectivity',
    {
      config: operate,
      schema: {
        tags,
        summary: 'Try its ports, and look for what could be in the way',
        params: idParams,
        response: { 200: connectivitySchema },
      },
    },
    async (request) => {
      const instance = await instances.get(request.params.id);
      const { state } = await lifecycle.status(instance.id);
      return testConnectivity(instance, await hosts.get(instance.host.id), state);
    },
  );

  app.delete(
    '/instances/:id',
    {
      config: { ...manage, fresh: true },
      schema: {
        tags,
        summary: 'Delete it with its container. `forget` leaves everything on the host.',
        params: idParams,
        querystring: deleteInstanceQuerySchema,
        response: { 202: jobSchema, 204: noContent },
      },
    },
    async (request, reply) => {
      const { storage, forget } = request.query;
      const instance = await instances.get(request.params.id);
      if (forget && instance.host.online) {
        throw conflict('host_online', 'The host is connected, so delete the instance normally');
      }
      const record = (trx: Db, details: Record<string, unknown>) =>
        audit.record(trx, {
          actor: actorOf(request),
          action: 'instance.deleted',
          target: target(instance),
          details,
        });
      if (!forget) {
        const job = await lifecycle.enqueueDelete(instance.id, storage);
        await record(db, { storage, jobId: job.id });
        return reply.code(202).send(job);
      }
      await instances.assertIdle(instance.id);
      await instances.delete(instance.id, (trx) => record(trx, { forget }));
      return reply.code(204).send(null);
    },
  );

  // Groups ---------------------------------------------------------------------------------------

  app.get(
    '/instance-groups',
    {
      config: { permission: 'instances.read', scope: 'any' },
      schema: { tags, response: { 200: z.array(groupSchema) } },
    },
    () => instances.groups(),
  );

  const groupTarget = (id: string, name: string) => ({ type: 'instance-group', id, name });
  const getGroup = async (trx: Db, id: string) => {
    const group = (await instances.groups(trx)).find((item) => item.id === id);
    if (!group) throw notFound('Group');
    return group;
  };

  app.post(
    '/instance-groups',
    {
      config: { permission: 'instances.manage', idempotent: true },
      schema: { tags, body: saveGroupSchema, response: { 201: groupSchema } },
    },
    async (request, reply) => {
      const group = await db.transaction().execute(async (trx) => {
        const { id } = await instances.saveGroup(trx, null, request.body.name);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'instance-group.created',
          target: groupTarget(id, request.body.name),
        });
        return getGroup(trx, id);
      });
      return reply.code(201).send(group);
    },
  );

  app.patch(
    '/instance-groups/:id',
    {
      config: { permission: 'instances.manage' },
      schema: { tags, params: idParams, body: saveGroupSchema, response: { 200: groupSchema } },
    },
    (request) =>
      db.transaction().execute(async (trx) => {
        const { id, was } = await instances.saveGroup(trx, request.params.id, request.body.name);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'instance-group.renamed',
          target: groupTarget(id, was),
          details: { newName: request.body.name },
        });
        return getGroup(trx, id);
      }),
  );

  app.delete(
    '/instance-groups/:id',
    {
      config: { permission: 'instances.manage' },
      schema: {
        tags,
        summary: 'Delete a group. Its instances stay.',
        params: idParams,
        response: { 204: noContent },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      await db.transaction().execute(async (trx) => {
        const name = await instances.deleteGroup(trx, id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'instance-group.deleted',
          target: groupTarget(id, name),
        });
      });
      return reply.code(204).send(null);
    },
  );

  // A changed state on a host is news for those who look at its instances.
  events.on('host', ({ id }) => {
    instances.announceHost(id).catch((error: unknown) => {
      context.logger.error({ err: error }, 'Could not announce changed instances');
    });
  });
  events.on('job', ({ resource }) => {
    const id = instances.idFrom(resource);
    if (id === null) return;
    instances.announce(id).catch((error: unknown) => {
      context.logger.error({ err: error }, 'Could not announce a changed instance');
    });
  });
}
