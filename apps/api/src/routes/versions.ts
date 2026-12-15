import { Readable } from 'node:stream';

import {
  distributionSchema,
  MAX_SERVER_JAR_BYTES,
  platformSchema,
  releaseDetailsSchema,
  releaseFilterSchema,
  releaseSchema,
  resolvedSoftwareSchema,
  saveDistributionSchema,
  savePlatformSchema,
  softwareSchema,
  uploadJarQuerySchema,
} from '@lavalink-manager/shared';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { badRequest } from '../errors.js';
import { actorOf } from '../plugins/auth.js';
import { displayName } from '../services/artifacts.js';
import { idParams, noContent, perMinute } from './common.js';

const tags = ['Versions'];
// Nothing here belongs to a host, so a permission for any host is enough to read it.
const read = { permission: 'updates.read', scope: 'any' } as const;
const manage = { permission: 'distributions.manage', fresh: true } as const;

export function versionRoutes(app: App, context: Context): void {
  releaseRoutes(app, context);
  distributionRoutes(app, context);
  platformRoutes(app, context);
  // In its own scope, because only this route receives a file.
  void app.register((scope, _options, done) => {
    uploadRoute(scope.withTypeProvider<ZodTypeProvider>(), context);
    done();
  });
}

function releaseRoutes(app: App, { db, artifacts, audit, versions, versionChecks }: Context) {
  app.get(
    '/versions',
    {
      config: read,
      schema: {
        tags,
        summary: 'Every known version, newest first, without its release notes',
        querystring: releaseFilterSchema,
        response: { 200: z.array(releaseSchema) },
      },
    },
    (request) => versions.list(request.query),
  );

  app.get(
    '/versions/:id',
    { config: read, schema: { tags, params: idParams, response: { 200: releaseDetailsSchema } } },
    (request) => versions.get(request.params.id),
  );

  app.post(
    '/versions/:id/check',
    {
      config: { ...read, ...perMinute(20) },
      schema: {
        tags,
        summary: 'Ask the registry which images this version has',
        params: idParams,
        response: { 200: releaseDetailsSchema },
      },
    },
    (request) => versionChecks.checkOne(request.params.id),
  );

  app.post(
    '/versions/resolve',
    {
      config: read,
      schema: {
        tags,
        summary: 'Find out what an instance with these settings would run. Changes nothing.',
        body: softwareSchema,
        response: { 200: resolvedSoftwareSchema },
      },
    },
    (request) => versions.resolve(request.body),
  );

  app.delete(
    '/versions/:id',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Delete a version that was uploaded',
        params: idParams,
        response: { 204: noContent },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const files = await db.transaction().execute(async (trx) => {
        const deleted = await versions.deleteUpload(trx, id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'version.deleted',
          target: { type: 'version', id, name: deleted.name },
        });
        return deleted.files;
      });
      await artifacts.dropUnused(files);
      return reply.code(204).send(null);
    },
  );
}

function distributionRoutes(app: App, { db, artifacts, audit, catalogue }: Context) {
  const target = (item: { id: string; name: string }) => ({
    type: 'distribution',
    id: item.id,
    name: item.name,
  });

  app.get(
    '/distributions',
    {
      config: read,
      schema: {
        tags,
        summary: 'Official Lavalink, and the forks, images and JAR files that were added',
        response: { 200: z.array(distributionSchema) },
      },
    },
    () => catalogue.distributions(),
  );

  app.post(
    '/distributions',
    {
      config: manage,
      schema: { tags, body: saveDistributionSchema, response: { 201: distributionSchema } },
    },
    async (request, reply) => {
      const created = await db.transaction().execute(async (trx) => {
        const id = await catalogue.createDistribution(trx, request.body);
        const item = await catalogue.distribution(id, trx);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'distribution.created',
          target: target(item),
          details: { repository: item.repository, image: item.image },
        });
        return item;
      });
      return reply.code(201).send(created);
    },
  );

  app.put(
    '/distributions/:id',
    {
      config: manage,
      schema: {
        tags,
        params: idParams,
        body: saveDistributionSchema,
        response: { 200: distributionSchema },
      },
    },
    (request) =>
      db.transaction().execute(async (trx) => {
        const { id } = request.params;
        await catalogue.updateDistribution(trx, id, request.body);
        const item = await catalogue.distribution(id, trx);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'distribution.updated',
          target: target(item),
          details: { repository: item.repository, image: item.image },
        });
        return item;
      }),
  );

  app.delete(
    '/distributions/:id',
    { config: manage, schema: { tags, params: idParams, response: { 204: noContent } } },
    async (request, reply) => {
      const files = await db.transaction().execute(async (trx) => {
        const item = await catalogue.distribution(request.params.id, trx);
        const used = await catalogue.deleteDistribution(trx, item.id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'distribution.deleted',
          target: target(item),
        });
        return used;
      });
      await artifacts.dropUnused(files);
      return reply.code(204).send(null);
    },
  );
}

function uploadRoute(app: App, { db, artifacts, audit, catalogue, versions }: Context) {
  app.removeAllContentTypeParsers();
  // Passes the data on as it arrives. The size is limited while it is written to disk.
  app.addContentTypeParser('application/java-archive', (_request, payload, parsed) => {
    parsed(null, payload);
  });

  app.post(
    '/distributions/:id/files',
    {
      config: { ...manage, ...perMinute(20) },
      schema: {
        tags,
        summary: 'Upload a server JAR file as a new version. Send the file itself as the body.',
        consumes: ['application/java-archive'],
        params: idParams,
        querystring: uploadJarQuerySchema,
        response: { 201: releaseDetailsSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { version, sha256 } = request.query;
      // First, so that nobody sends a large file for nothing.
      const adapter = await catalogue.adapter(id);
      versions.assertTakesUploads(adapter);
      const name = displayName(request.query.name);
      const body: unknown = request.body;
      if (!(body instanceof Readable)) throw badRequest('invalid_jar', 'The file is missing');

      const jar = await artifacts.receive(body, MAX_SERVER_JAR_BYTES, sha256);
      try {
        const added = await db.transaction().execute(async (trx) => {
          await artifacts.register(trx, jar);
          const release = await versions.addUpload(trx, id, jar, { name, version });
          await audit.record(trx, {
            actor: actorOf(request),
            action: 'version.uploaded',
            target: {
              type: 'version',
              id: release.id,
              name: `${adapter.displayName} ${release.version}`,
            },
            details: { file: name, sha256: jar.sha256, size: jar.size },
          });
          return release;
        });
        return await reply.code(201).send(await versions.get(added.id));
      } finally {
        // Deletes the file if it could not be added, unless another version has the same one.
        await artifacts.dropUnused([jar.sha256]);
      }
    },
  );
}

function platformRoutes(app: App, { db, audit, catalogue }: Context) {
  const target = (item: { id: string; name: string }) => ({
    type: 'platform',
    id: item.id,
    name: item.name,
  });

  app.get(
    '/platforms',
    {
      config: read,
      schema: {
        tags,
        summary: 'Voice platforms that an instance can serve',
        response: { 200: z.array(platformSchema) },
      },
    },
    () => catalogue.platforms(),
  );

  app.post(
    '/platforms',
    {
      config: manage,
      schema: { tags, body: savePlatformSchema, response: { 201: platformSchema } },
    },
    async (request, reply) => {
      const created = await db.transaction().execute(async (trx) => {
        const id = await catalogue.savePlatform(trx, null, request.body);
        const item = await catalogue.platform(id, trx);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'platform.created',
          target: target(item),
        });
        return item;
      });
      return reply.code(201).send(created);
    },
  );

  app.put(
    '/platforms/:id',
    {
      config: manage,
      schema: {
        tags,
        params: idParams,
        body: savePlatformSchema,
        response: { 200: platformSchema },
      },
    },
    (request) =>
      db.transaction().execute(async (trx) => {
        const id = await catalogue.savePlatform(trx, request.params.id, request.body);
        const item = await catalogue.platform(id, trx);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'platform.updated',
          target: target(item),
        });
        return item;
      }),
  );

  app.delete(
    '/platforms/:id',
    { config: manage, schema: { tags, params: idParams, response: { 204: noContent } } },
    async (request, reply) => {
      await db.transaction().execute(async (trx) => {
        const item = await catalogue.platform(request.params.id, trx);
        await catalogue.deletePlatform(trx, item.id);
        await audit.record(trx, {
          actor: actorOf(request),
          action: 'platform.deleted',
          target: target(item),
        });
      });
      return reply.code(204).send(null);
    },
  );
}
