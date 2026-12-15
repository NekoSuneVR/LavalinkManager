import { createReadStream } from 'node:fs';

import { randomToken } from '@lavalink-manager/crypto';
import {
  agentCloseCodes,
  decodeMessage,
  encodeMessage,
  enrolRequestSchema,
  enrolResponseSchema,
  type FromAgent,
  fromAgentSchema,
  SUPPORTED_PROTOCOLS,
} from '@lavalink-manager/shared';

import { z } from 'zod';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { notFound } from '../errors.js';
import { perMinute } from './common.js';

const AUTHENTICATION_MS = 10_000;
/** Before an agent proved who it is, only one short message is expected. */
const MAX_FIRST_MESSAGE_BYTES = 4096;

export interface AgentTimings {
  readonly heartbeatMs: number;
  readonly silenceMs: number;
}

/** Used by agents only. They prove who they are with a token or a key, never with a session. */
export function agentRoutes(
  app: App,
  context: Context,
  timings: AgentTimings,
  signInLimit: number,
): void {
  const { agents, artifacts, hosts, logger, tickets } = context;

  app.post(
    '/enrol',
    {
      config: { auth: 'agent', ...perMinute(signInLimit) },
      schema: { hide: true, body: enrolRequestSchema, response: { 200: enrolResponseSchema } },
    },
    (request) => hosts.enrol(request.body, request.ip),
  );

  /** The ticket was sent to one agent over its own connection, and proves that it may read this. */
  app.get(
    '/files/:ticket',
    {
      config: { auth: 'agent' },
      schema: { hide: true, params: z.object({ ticket: z.string().max(100) }) },
    },
    async (request, reply) => {
      const sha256 = tickets.read(request.params.ticket);
      const file = sha256 === null ? null : await artifacts.find(sha256);
      if (!file) throw notFound('File');
      return reply
        .type('application/java-archive')
        .header('content-length', file.size)
        .send(createReadStream(artifacts.path(file.sha256)));
    },
  );

  app.get(
    '/connect',
    { websocket: true, config: { auth: 'agent' }, schema: { hide: true } },
    (socket, request) => {
      const nonce = randomToken();
      let heardAt = Date.now();
      let agent: { readonly id: string; readonly hostId: string } | null = null;
      /** One message at a time, so that a report is saved before the result that follows it. */
      let queue = Promise.resolve();

      const authenticate = async (message: FromAgent | null) => {
        if (message?.type !== 'authenticate') {
          socket.close(agentCloseCodes.unauthorised, 'Authenticate first');
          return;
        }
        const { payload } = message;
        const protocol = Math.max(
          ...payload.protocols.filter((version) => SUPPORTED_PROTOCOLS.includes(version)),
        );
        if (!Number.isFinite(protocol)) {
          socket.close(agentCloseCodes.unsupported, 'No common protocol version');
          return;
        }
        const result = await hosts.authenticate(payload, nonce);
        if ('refused' in result) {
          logger.warn({ agentId: payload.agentId, ip: request.ip }, 'Refused an agent');
          socket.close(result.refused, 'Refused');
          return;
        }
        const { hostId, hostName } = result;
        agents.attach(hostId, socket);
        agent = { id: payload.agentId, hostId };
        // Asked again after attaching, so that revoking it at this moment cannot be missed.
        const accepted = await hosts.markSeen(payload.agentId, {
          version: payload.agentVersion,
          ip: request.ip,
        });
        if (!accepted) {
          socket.close(agentCloseCodes.revoked, 'Refused');
          return;
        }
        clearTimeout(deadline);
        socket.send(encodeMessage({ type: 'welcome', payload: { protocol, hostName } }));
        agents.resume(hostId, socket);
        logger.info({ hostId, ip: request.ip }, 'Agent connected');
        await hosts.announce(hostId);
      };

      const receive = async (raw: Buffer) => {
        if (socket.readyState !== socket.OPEN) return;
        if (!agent) {
          const isShort = raw.length <= MAX_FIRST_MESSAGE_BYTES;
          await authenticate(isShort ? decodeMessage(fromAgentSchema, raw.toString()) : null);
          return;
        }
        const message = decodeMessage(fromAgentSchema, raw.toString());
        if (message?.type === 'report') {
          await hosts.saveReport(agent.hostId, agent.id, message.payload);
        } else if (message?.type === 'progress' || message?.type === 'result') {
          agents.receive(agent.hostId, message);
        } else {
          logger.warn({ hostId: agent.hostId }, 'Ignored a message from an agent');
        }
      };

      const deadline = setTimeout(() => {
        socket.close(agentCloseCodes.timeout, 'Too slow');
      }, AUTHENTICATION_MS);
      const heartbeat = setInterval(() => {
        if (Date.now() - heardAt > timings.silenceMs) socket.terminate();
        else socket.ping();
      }, timings.heartbeatMs);

      socket.on('pong', () => {
        heardAt = Date.now();
      });
      socket.on('message', (raw: Buffer) => {
        heardAt = Date.now();
        queue = queue
          .then(() => receive(raw))
          .catch((error: unknown) => {
            logger.error({ err: error }, 'Could not handle a message from an agent');
            socket.close(1011, 'Internal error');
          });
      });
      socket.on('error', (error: Error) => {
        logger.debug({ err: error }, 'Agent connection error');
      });
      socket.on('close', () => {
        clearTimeout(deadline);
        clearInterval(heartbeat);
        // Waits for a message that is still being handled, which may attach this connection.
        void queue.then(() => {
          if (!agent || !agents.detach(agent.hostId, socket)) return;
          const { hostId } = agent;
          logger.info({ hostId }, 'Agent disconnected');
          hosts.announce(hostId).catch((error: unknown) => {
            logger.error({ err: error }, 'Could not announce that a host is offline');
          });
        });
      });

      socket.send(encodeMessage({ type: 'challenge', payload: { nonce } }));
    },
  );
}
