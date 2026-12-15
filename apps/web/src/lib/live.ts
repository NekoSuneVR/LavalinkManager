'use client';

import { type Channel, type Job, type Page, serverMessageSchema } from '@lavalink-manager/shared';
import { type InfiniteData, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { queries } from './queries';

export type LiveState = 'connecting' | 'live' | 'unavailable';

const SIGNED_OUT = 4401;
const MAX_WAIT_MS = 30_000;

/** Those are asked again when somebody changes the form, and each one asks the host. */
const isNotCheck = ({ queryKey }: { readonly queryKey: readonly unknown[] }) =>
  queryKey[1] !== 'check';

type JobPages = InfiniteData<Page<Job>>;

/** Puts a changed job in the loaded list. Returns null if the list has to be loaded again. */
function withJob(data: JobPages, job: Job): JobPages | null {
  if (!data.pages.some((page) => page.items.some((item) => item.id === job.id))) return null;
  const pages = data.pages.map((page) => ({
    ...page,
    items: page.items.map((item) => (item.id === job.id ? job : item)),
  }));
  return { ...data, pages };
}

/** Keeps what is on screen up to date, and connects again after an interruption. */
export function useLive(...channels: Channel[]): LiveState {
  const client = useQueryClient();
  const [state, setState] = useState<LiveState>('connecting');

  // Text, so that a new array with the same channels does not connect again.
  const wanted = channels.join();

  useEffect(() => {
    if (!wanted) return;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let stopped = false;

    const receive = (event: MessageEvent<string>) => {
      const message = serverMessageSchema.safeParse(JSON.parse(event.data));
      if (!message.success) return;
      if (message.data.type === 'subscribed') {
        failures = 0;
        setState('live');
        // Something may have changed before the connection was ready.
        void client.invalidateQueries({ queryKey: [message.data.channel] });
      } else if (message.data.type === 'event' && message.data.channel === 'hosts') {
        void client.invalidateQueries({ queryKey: ['hosts'] });
      } else if (message.data.type === 'event' && message.data.channel === 'instances') {
        void client.invalidateQueries({ queryKey: ['instances'], predicate: isNotCheck });
      } else if (message.data.type === 'event') {
        const job = message.data.data;
        if (job.type === 'versions.refresh') {
          void client.invalidateQueries({ queryKey: ['versions'] });
          void client.invalidateQueries({ queryKey: ['distributions'] });
        }
        for (const query of client.getQueryCache().findAll({ queryKey: ['jobs'] })) {
          const data = query.state.data as JobPages | undefined;
          // With a filter, a change of state can add or remove a row.
          const filtered = Object.keys(query.queryKey[1] as object).length > 0;
          const next = data && !filtered ? withJob(data, job) : null;
          if (next) client.setQueryData(query.queryKey, next);
          else void client.invalidateQueries({ queryKey: query.queryKey });
        }
      }
    };
    const connect = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${scheme}://${location.host}/api/v1/ws`);
      socket.onopen = () => {
        for (const channel of wanted.split(',')) {
          socket?.send(JSON.stringify({ type: 'subscribe', channel }));
        }
      };
      socket.onmessage = receive;
      socket.onclose = (event) => {
        if (stopped) return;
        if (event.code === SIGNED_OUT) {
          void client.invalidateQueries({ queryKey: queries.me.queryKey });
        }
        failures += 1;
        setState(failures > 2 ? 'unavailable' : 'connecting');
        retry = setTimeout(connect, Math.min(MAX_WAIT_MS, 1000 * 2 ** failures));
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      socket?.close();
    };
  }, [client, wanted]);

  return state;
}
