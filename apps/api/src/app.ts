import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import { Keyring, Redactor } from '@lavalink-manager/crypto';
import type { OpenDatabase } from '@lavalink-manager/db';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  LogController,
  type RawServerDefault,
} from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Logger } from 'pino';

import type { Config } from './config.js';
import type { Context } from './context.js';
import { ApiError } from './errors.js';
import { Events } from './events.js';
import { authPlugin } from './plugins/auth.js';
import { idempotencyPlugin } from './plugins/idempotency.js';
import { registerRoutes } from './routes/index.js';
import { Access } from './services/access.js';
import { Audit } from './services/audit.js';
import { Jobs, type JobTimings } from './services/jobs.js';
import { type DiscordEndpoints, Providers } from './services/providers.js';
import { pruneJob } from './services/prune.js';
import { Secrets } from './services/secrets.js';
import { Sessions } from './services/sessions.js';
import { Settings } from './services/settings.js';
import { VERSION } from './version.js';

export type App = FastifyInstance<
  RawServerDefault,
  IncomingMessage,
  ServerResponse,
  FastifyBaseLogger,
  ZodTypeProvider
>;

export interface AppOptions {
  readonly config: Config;
  readonly database: OpenDatabase;
  readonly masterKeys: readonly string[];
  readonly logger: Logger;
  readonly redactor: Redactor;
  readonly jobTimings?: Partial<JobTimings>;
  readonly discordEndpoints?: DiscordEndpoints;
  /** Requests per minute for each address. */
  readonly rateLimits?: { readonly general: number; readonly signIn: number };
}

export function createContext(options: AppOptions): Context {
  const { config, database, logger, redactor } = options;
  const { db } = database;
  const keyring = new Keyring(options.masterKeys);
  const events = new Events();
  const access = new Access(db);
  const secrets = new Secrets(db, keyring, redactor);
  const settings = new Settings(db);
  const jobs = new Jobs(db, events, logger, redactor, options.jobTimings);
  jobs.define(pruneJob(db, settings));
  return {
    config,
    db,
    databaseKind: database.kind,
    keyring,
    redactor,
    logger,
    events,
    access,
    audit: new Audit(db, redactor),
    jobs,
    providers: new Providers(db, secrets, config, options.discordEndpoints),
    secrets,
    sessions: new Sessions(db, access, events),
    settings,
    startedAt: Date.now(),
  };
}

export async function buildApp(options: AppOptions) {
  const context = createContext(options);
  await context.secrets.assertKeysAvailable();
  const { config, logger } = context;
  // Pino's own type is narrower, and would change the type of every route.
  const loggerInstance: FastifyBaseLogger = logger;
  const limits = options.rateLimits ?? { general: 600, signIn: 20 };

  const app: App = Fastify({
    loggerInstance,
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: config.trustProxy,
    genReqId: () => randomUUID(),
    bodyLimit: 256 * 1024,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addHook('onRequest', (request, reply, done) => {
    reply.header('x-request-id', request.id).header('cache-control', 'no-store');
    done();
  });
  app.addHook('onResponse', (request, reply, done) => {
    // The route pattern, never the real address, which can contain codes and search terms.
    logger.info(
      {
        requestId: request.id,
        method: request.method,
        route: request.routeOptions.url ?? 'unknown',
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
        ip: request.ip,
      },
      'request',
    );
    done();
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    const send = (status: number, code: string, message: string, details?: unknown) =>
      reply.code(status).send({ error: { code, message, details, requestId: request.id } });

    if (error instanceof ApiError) {
      return send(error.statusCode, error.code, error.message, error.details);
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = error.validation.map((issue) => ({
        path: issue.instancePath.replace(/^\//, '').replaceAll('/', '.'),
        message: issue.message,
      }));
      return send(400, 'validation_failed', 'Some values are not valid', details);
    }
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number') {
      const { statusCode } = error;
      if (statusCode === 429) {
        return send(429, 'too_many_requests', 'Too many requests. Try again later.');
      }
      if (statusCode >= 400 && statusCode < 500) {
        return send(statusCode, 'bad_request', error.message);
      }
    }
    logger.error({ err: error, requestId: request.id }, 'Request failed');
    return send(500, 'internal_error', 'Something went wrong. The server log has details.');
  });
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({
      error: { code: 'not_found', message: 'There is no such endpoint', requestId: request.id },
    }),
  );

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
  });
  await app.register(rateLimit, { max: limits.general, timeWindow: 60_000 });
  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });
  await app.register(authPlugin, { context });
  await app.register(idempotencyPlugin, { context });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Lavalink Manager API',
        version: VERSION,
        description:
          'Send an API key as `Authorization: Bearer <key>`. Changes made with a browser session must come from the dashboard address. List endpoints return `nextCursor`; pass it as `cursor` to get the next page.',
      },
      components: {
        securitySchemes: {
          apiKey: { type: 'http', scheme: 'bearer' },
          session: { type: 'apiKey', in: 'cookie', name: 'lm_session' },
        },
      },
    },
    transform: (input) => {
      const { schema, ...rest } = jsonSchemaTransform(input);
      const { auth = 'any', permission, fresh, idempotent } = input.route.config ?? {};
      const notes = [
        permission && `Needs the \`${permission}\` permission.`,
        fresh && 'Needs a recent sign-in, so API keys cannot use it.',
        idempotent && 'Accepts an `Idempotency-Key` header.',
      ].filter(Boolean);
      const security =
        auth === 'none'
          ? []
          : auth === 'session' || fresh
            ? [{ session: [] }]
            : [{ apiKey: [] }, { session: [] }];
      return {
        ...rest,
        schema: {
          ...schema,
          security,
          ...(notes.length > 0 ? { description: notes.join(' ') } : {}),
        },
      };
    },
  });
  await app.register(swaggerUi, { routePrefix: '/api/docs', staticCSP: true });

  await app.register(
    (scope, _options, done) => {
      registerRoutes(scope.withTypeProvider<ZodTypeProvider>(), context, limits.signIn);
      done();
    },
    { prefix: '/api/v1' },
  );

  app.addHook('onClose', async () => {
    await context.jobs.stop();
    await context.db.destroy();
  });
  return { app, context };
}
