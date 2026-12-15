'use client';

import type { AuditEntry, Job } from '@lavalink-manager/shared';
import { type UseInfiniteQueryResult, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  AudioLines,
  CircleCheck,
  ListChecks,
  ScrollText,
  Server,
  TriangleAlert,
} from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { auditActor, auditText } from '@/components/parts/audit-text';
import { HostState } from '@/components/parts/host-text';
import { InstanceState } from '@/components/parts/instance-text';
import { JobState, jobTitle } from '@/components/parts/job-text';
import { Empty, Failure, Loaded, Loading } from '@/components/ui/data';
import { PageHeader, Section, Time } from '@/components/ui/display';
import { useLive } from '@/lib/live';
import { auditQuery, jobsQuery, queries, useCan, useMe } from '@/lib/queries';

const MoreLink = ({ href, children }: { readonly href: string; readonly children: ReactNode }) => (
  <Link href={href} className="flex items-center gap-1 text-accent hover:underline">
    {children}
    <ArrowRight className="size-4" aria-hidden />
  </Link>
);

/** The first few rows of a longer list. */
function Recent<T extends { id: string }>({
  query,
  empty,
  children,
}: {
  readonly query: UseInfiniteQueryResult<{ pages: { items: T[] }[] }>;
  readonly empty: ReactNode;
  readonly children: (item: T) => ReactNode;
}) {
  if (!query.data) {
    return query.isError ? (
      <Failure error={query.error} onRetry={() => void query.refetch()} />
    ) : (
      <Loading />
    );
  }
  const items = query.data.pages[0]?.items.slice(0, 6) ?? [];
  if (items.length === 0) return empty;
  return (
    <ul className="divide-y">
      {items.map((item) => (
        <li key={item.id} className="flex items-center justify-between gap-4 px-5 py-3">
          {children(item)}
        </li>
      ))}
    </ul>
  );
}

function RecentJobs() {
  const query = useInfiniteQuery(jobsQuery({}));
  return (
    <Section flush title="Recent jobs" action={<MoreLink href="/jobs">All jobs</MoreLink>}>
      <Recent<Job>
        query={query}
        empty={
          <Empty icon={ListChecks} title="No jobs yet">
            Background work appears here.
          </Empty>
        }
      >
        {(job) => (
          <>
            <span className="min-w-0 truncate">{jobTitle(job.type)}</span>
            <span className="flex shrink-0 items-center gap-3 text-muted">
              <Time at={job.createdAt} />
              <JobState job={job} />
            </span>
          </>
        )}
      </Recent>
    </Section>
  );
}

function RecentActivity() {
  const query = useInfiniteQuery(auditQuery({}));
  return (
    <Section flush title="Recent activity" action={<MoreLink href="/audit">Audit log</MoreLink>}>
      <Recent<AuditEntry>
        query={query}
        empty={<Empty icon={ScrollText} title="Nothing has happened yet" />}
      >
        {(entry) => (
          <>
            <span className="min-w-0">
              <span className="font-medium">{auditActor(entry)}</span> {auditText(entry)}
            </span>
            <span className="shrink-0 text-muted">
              <Time at={entry.at} />
            </span>
          </>
        )}
      </Recent>
    </Section>
  );
}

function HostOverview() {
  const hosts = useQuery(queries.hosts);
  return (
    <Section flush title="Docker hosts" action={<MoreLink href="/hosts">All hosts</MoreLink>}>
      <Loaded query={hosts}>
        {(items) =>
          items.length === 0 ? (
            <Empty icon={Server} title="No hosts yet">
              Add the servers that should run Lavalink.
            </Empty>
          ) : (
            <ul className="divide-y">
              {items.slice(0, 6).map((host) => (
                <li key={host.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <Link href={`/hosts/${host.id}`} className="min-w-0 truncate hover:underline">
                    {host.name}
                  </Link>
                  <HostState state={host.state} />
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </Section>
  );
}

function InstanceOverview() {
  const instances = useQuery(queries.instances);
  return (
    <Section flush title="Instances" action={<MoreLink href="/instances">All instances</MoreLink>}>
      <Loaded query={instances}>
        {(items) =>
          items.length === 0 ? (
            <Empty icon={AudioLines} title="No instances yet">
              Your Lavalink servers appear here.
            </Empty>
          ) : (
            <ul className="divide-y">
              {items.slice(0, 6).map((instance) => (
                <li key={instance.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <Link
                    href={`/instances/${instance.id}`}
                    className="min-w-0 truncate hover:underline"
                  >
                    {instance.name}
                  </Link>
                  <InstanceState instance={instance} />
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </Section>
  );
}

interface Concern {
  readonly text: string;
  readonly href: string;
  readonly action: string;
}

function Attention() {
  const me = useMe();
  const can = useCan();
  const system = useQuery({ ...queries.system, enabled: can('system.read') });
  const hosts = useQuery({ ...queries.hosts, enabled: can('hosts.read', 'any') });
  const instances = useQuery({ ...queries.instances, enabled: can('instances.read', 'any') });
  const offline = hosts.data?.filter((host) => host.state === 'offline') ?? [];
  const old = system.data?.encryption.secretsOnOldKeys ?? 0;

  const concerns: Concern[] = offline.map((host) => ({
    text: `The agent on ${host.name} is not connected.`,
    href: `/hosts/${host.id}`,
    action: 'Open host',
  }));
  for (const { id, name, state, activity, problem } of instances.data ?? []) {
    if (activity) continue;
    const texts: Partial<Record<typeof state, string>> = {
      failed: `${name} stopped by itself.`,
      restarting: `${name} keeps restarting.`,
      missing: `The container of ${name} is gone.`,
    };
    const text = texts[state] ?? (problem && `The last action for ${name} failed.`);
    if (text) concerns.push({ text, href: `/instances/${id}`, action: 'Open instance' });
  }
  if (!me.twoFactorEnabled && me.hasPassword) {
    concerns.push({
      text: 'Your account is protected by a password only. Add two-factor authentication.',
      href: '/account',
      action: 'Turn on',
    });
  }
  if (me.twoFactorEnabled && me.recoveryCodesLeft < 3) {
    concerns.push({
      text: `You have ${me.recoveryCodesLeft} recovery codes left.`,
      href: '/account',
      action: 'Make new ones',
    });
  }
  if (old > 0) {
    concerns.push({
      text: `${old} stored ${old === 1 ? 'secret uses' : 'secrets use'} an old encryption key.`,
      href: '/settings',
      action: 'Open settings',
    });
  }

  return (
    <Section title="Needs attention">
      {concerns.length === 0 ? (
        <p className="flex items-center gap-2 text-muted">
          <CircleCheck className="size-4 shrink-0 text-good" aria-hidden />
          Nothing right now.
        </p>
      ) : (
        <ul className="grid gap-2.5">
          {concerns.map((concern) => (
            <li key={concern.text} className="flex flex-wrap justify-between gap-x-6 gap-y-1">
              <span className="flex gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                {concern.text}
              </span>
              <MoreLink href={concern.href}>{concern.action}</MoreLink>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function Overview() {
  const can = useCan();
  useLive('hosts', 'instances', 'jobs');
  return (
    <>
      <PageHeader title="Overview" />
      <Attention />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        {can('instances.read', 'any') && <InstanceOverview />}
        {can('hosts.read', 'any') && <HostOverview />}
      </div>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        {can('audit.read') && <RecentActivity />}
        {can('jobs.read') && <RecentJobs />}
      </div>
    </>
  );
}
