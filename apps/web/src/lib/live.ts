'use client';

import { type Job, type Page, serverMessageSchema } from '@lavalink-manager/shared';
import { type InfiniteData, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { queries } from './queries';

export type LiveState = 'connecting' | 'live' | 'unavailable';

const SIGNED_OUT = 4401;
const MAX_WAIT_MS = 30_000;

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

/** Keeps the jobs on screen up to date, and connects again after an interruption. */
export function useLiveJobs(enabled = true): LiveState {
  const client = useQueryClient();
  const [state, setState] = useState<LiveState>('connecting');

  useEffect(() => {
    if (!enabled) return;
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
        void client.invalidateQueries({ queryKey: ['jobs'] });
      } else if (message.data.type === 'event') {
        const job = message.data.data;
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
      socket.onopen = () => socket?.send(JSON.stringify({ type: 'subscribe', channel: 'jobs' }));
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
  }, [client, enabled]);

  return state;
}
