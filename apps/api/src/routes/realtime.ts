import {
  type Channel,
  channelPermissions,
  clientMessageSchema,
  type Job,
  type ServerMessage,
} from '@lavalink-manager/shared';

import type { App } from '../app.js';
import type { Context } from '../context.js';
import { cookiesFor, principalOf } from '../plugins/auth.js';
import { can, type Principal } from '../services/access.js';

const CHECK_MS = 30_000;
/** A client this far behind is disconnected, so that it cannot fill the server's memory. */
const MAX_BUFFERED_BYTES = 1024 * 1024;
const CLOSE_SIGNED_OUT = 4401;
const CLOSE_TOO_SLOW = 4408;

export function realtimeRoutes(app: App, context: Context): void {
  const { events, sessions } = context;
  const jar = cookiesFor(context.config.publicUrl);

  app.get(
    '/ws',
    {
      websocket: true,
      schema: {
        tags: ['Live updates'],
        summary: 'WebSocket for live updates',
        description:
          'Send `{"type":"subscribe","channel":"jobs"}`. Events arrive as `{"type":"event","channel":"jobs","data":{...}}`.',
      },
    },
    (socket, request) => {
      let principal: Principal = principalOf(request);
      const channels = new Set<Channel>();
      let alive = true;

      const send = (message: ServerMessage) => {
        if (socket.readyState !== socket.OPEN) return;
        if (socket.bufferedAmount > MAX_BUFFERED_BYTES) socket.close(CLOSE_TOO_SLOW, 'Too slow');
        else socket.send(JSON.stringify(message));
      };

      /** Access can end, or shrink, while the connection is open. */
      const recheck = async () => {
        const bearer = request.headers.authorization?.replace(/^Bearer /i, '');
        const current =
          bearer === undefined
            ? await sessions.fromSession(request.cookies[jar.session] ?? '')
            : await sessions.fromApiKey(bearer);
        if (!current) {
          socket.close(CLOSE_SIGNED_OUT, 'Signed out');
          return;
        }
        principal = current;
        for (const channel of channels) {
          if (can(principal, channelPermissions[channel])) continue;
          channels.delete(channel);
          send({ type: 'unsubscribed', channel });
        }
      };
      const runRecheck = () => {
        recheck().catch((error: unknown) => {
          context.logger.error({ err: error }, 'Could not check a live connection');
          socket.close(1011, 'Internal error');
        });
      };

      const timer = setInterval(() => {
        if (!alive) {
          socket.terminate();
          return;
        }
        alive = false;
        socket.ping();
        runRecheck();
      }, CHECK_MS);
      const onJob = (data: Job) => {
        if (channels.has('jobs')) send({ type: 'event', channel: 'jobs', data });
      };
      events.on('job', onJob);
      events.on('accessChanged', runRecheck);

      socket.on('pong', () => {
        alive = true;
      });
      socket.on('close', () => {
        clearInterval(timer);
        events.off('job', onJob);
        events.off('accessChanged', runRecheck);
      });
      socket.on('error', (error: Error) => {
        context.logger.debug({ err: error }, 'Live connection error');
      });
      socket.on('message', (raw: Buffer) => {
        let json: unknown;
        try {
          json = JSON.parse(raw.toString());
        } catch {
          json = undefined;
        }
        const parsed = clientMessageSchema.safeParse(json);
        if (!parsed.success) {
          send({ type: 'error', code: 'invalid_message', message: 'The message is not valid' });
          return;
        }
        const { type, channel } = parsed.data;
        if (type === 'unsubscribe') {
          channels.delete(channel);
          send({ type: 'unsubscribed', channel });
        } else if (can(principal, channelPermissions[channel])) {
          channels.add(channel);
          send({ type: 'subscribed', channel });
        } else {
          send({ type: 'error', code: 'forbidden', message: `You cannot follow ${channel}` });
        }
      });
    },
  );
}
