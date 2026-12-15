import type {
  ApiKey,
  AuditEntry,
  Identity,
  Job,
  Me,
  Page,
  Permission,
  Provider,
  PublicProvider,
  Retention,
  Role,
  SecretInfo,
  SessionInfo,
  SystemInfo,
  User,
} from '@lavalink-manager/shared';
import {
  infiniteQueryOptions,
  queryOptions,
  useQuery,
  useSuspenseQuery,
} from '@tanstack/react-query';

import { api } from './api';

const get = <T>(key: string, path: string) =>
  queryOptions({ queryKey: [key], queryFn: ({ signal }) => api<T>(path, { signal }) });

export const queries = {
  setup: get<{ required: boolean }>('setup', '/setup'),
  me: get<Me>('me', '/auth/me'),
  publicProviders: get<PublicProvider[]>('public-providers', '/auth/providers'),
  users: get<User[]>('users', '/users'),
  roles: get<Role[]>('roles', '/roles'),
  apiKeys: get<ApiKey[]>('api-keys', '/api-keys'),
  secrets: get<SecretInfo[]>('secrets', '/secrets'),
  providers: get<Provider[]>('providers', '/sign-in-providers'),
  retention: get<Retention>('retention', '/settings/retention'),
  system: get<SystemInfo>('system', '/system'),
  sessions: get<SessionInfo[]>('sessions', '/account/sessions'),
  identities: get<Identity[]>('identities', '/account/identities'),
};

const pages = <T>(key: string, path: string, filter: Record<string, string>) =>
  infiniteQueryOptions({
    queryKey: [key, filter],
    initialPageParam: '',
    queryFn: ({ signal, pageParam }) => {
      const query = new URLSearchParams(Object.entries(filter).filter(([, value]) => value));
      if (pageParam) query.set('cursor', pageParam);
      return api<Page<T>>(`${path}?${query.toString()}`, { signal });
    },
    getNextPageParam: (page) => page.nextCursor,
  });

export const auditQuery = (filter: Record<string, string>) =>
  pages<AuditEntry>('audit', '/audit', filter);
export const jobsQuery = (filter: Record<string, string>) => pages<Job>('jobs', '/jobs', filter);

/** The signed-in person. The app shell has already loaded it for every page inside. */
export const useMe = (): Me => useSuspenseQuery(queries.me).data;

/** Only decides what to show. The API checks every request itself. */
export function useCan(): (permission: Permission) => boolean {
  const { data } = useQuery(queries.me);
  return (permission) => data?.permissions.includes(permission) ?? false;
}
