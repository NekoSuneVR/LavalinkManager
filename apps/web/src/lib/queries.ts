import type {
  ApiKey,
  AuditEntry,
  Distribution,
  Group,
  Host,
  HostNetwork,
  Identity,
  Instance,
  InstanceCheck,
  InstanceStatus,
  Job,
  ManagedNetwork,
  Me,
  Page,
  Permission,
  Platform,
  Provider,
  PublicProvider,
  Release,
  ReleaseDetails,
  ResolvedSoftware,
  Resources,
  Retention,
  Role,
  SecretInfo,
  SessionInfo,
  Software,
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
  hosts: get<Host[]>('hosts', '/hosts'),
  versions: get<Release[]>('versions', '/versions'),
  instances: get<Instance[]>('instances', '/instances'),
  instanceGroups: get<Group[]>('instance-groups', '/instance-groups'),
  distributions: get<Distribution[]>('distributions', '/distributions'),
  platforms: get<Platform[]>('platforms', '/platforms'),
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

export const hostQuery = (id: string) =>
  queryOptions({
    queryKey: ['hosts', id],
    queryFn: ({ signal }) => api<Host>(`/hosts/${id}`, { signal }),
  });
export const hostNetworkQuery = (id: string) =>
  queryOptions({
    queryKey: ['hosts', id, 'network'],
    queryFn: ({ signal }) => api<HostNetwork>(`/hosts/${id}/network`, { signal }),
  });
export const managedNetworksQuery = (id: string) =>
  queryOptions({
    queryKey: ['hosts', id, 'networks'],
    queryFn: ({ signal }) => api<ManagedNetwork[]>(`/hosts/${id}/networks`, { signal }),
  });
export const instanceQuery = (id: string) =>
  queryOptions({
    queryKey: ['instances', id],
    queryFn: ({ signal }) => api<Instance>(`/instances/${id}`, { signal }),
  });
export const instanceJobsQuery = (id: string) =>
  queryOptions({
    queryKey: ['instances', id, 'jobs'],
    queryFn: ({ signal }) => api<Job[]>(`/instances/${id}/jobs`, { signal }),
  });
/** Asks Lavalink itself, through the agent. */
export const instanceStatusQuery = (id: string) =>
  queryOptions({
    queryKey: ['instances', id, 'status'],
    queryFn: ({ signal }) => api<InstanceStatus>(`/instances/${id}/status`, { signal }),
    refetchInterval: 15_000,
    retry: false,
  });
/** Changes nothing. `body` fits `checkInstanceSchema`, and null is not asked. */
export const instanceCheckQuery = (body: unknown) =>
  queryOptions({
    queryKey: ['instances', 'check', body],
    queryFn: ({ signal }) =>
      api<InstanceCheck>('/instances/check', { method: 'POST', body, signal }),
    enabled: body !== null,
    placeholderData: (previous) => previous,
    retry: false,
  });
export const versionQuery = (id: string) =>
  queryOptions({
    queryKey: ['versions', id],
    queryFn: ({ signal }) => api<ReleaseDetails>(`/versions/${id}`, { signal }),
  });
/** Changes nothing, although it is a POST: the settings are too long for an address. */
export const resolveQuery = (software: Software) =>
  queryOptions({
    queryKey: ['versions', 'resolve', software],
    queryFn: ({ signal }) =>
      api<ResolvedSoftware>('/versions/resolve', { method: 'POST', body: software, signal }),
    placeholderData: (previous) => previous,
  });
/** Asks the agent each time, so nothing here is stored by the manager. */
export const resourcesQuery = (id: string) =>
  queryOptions({
    queryKey: ['resources', id],
    queryFn: ({ signal }) => api<Resources>(`/hosts/${id}/resources`, { signal }),
    retry: false,
  });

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

/**
 * Only decides what to show. The API checks every request itself. Give a host to include
 * permissions for that host, or `any` to ask whether there is at least one host or instance. Give
 * an instance together with its host.
 */
export function useCan(): (permission: Permission, host?: string, instance?: string) => boolean {
  const { data } = useQuery(queries.me);
  return (permission, host, instance) => {
    if (!data) return false;
    const { permissions, hostPermissions, instancePermissions } = data;
    const lists =
      host === 'any'
        ? [...Object.values(hostPermissions), ...Object.values(instancePermissions)]
        : [hostPermissions[host ?? ''] ?? [], instancePermissions[instance ?? ''] ?? []];
    return [permissions, ...lists].some((list) => list.includes(permission));
  };
}
