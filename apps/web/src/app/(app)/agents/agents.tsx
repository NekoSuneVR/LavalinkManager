'use client';

import type { Host } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Cable } from 'lucide-react';
import Link from 'next/link';

import { Guard } from '@/components/parts/guard';
import { HostActions } from '@/components/parts/host-actions';
import { HostState } from '@/components/parts/host-text';
import { LiveBadge } from '@/components/parts/live-badge';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { PageHeader, Section, Time } from '@/components/ui/display';
import { useLive } from '@/lib/live';
import { queries, useCan } from '@/lib/queries';

type Connected = Host & { readonly agent: NonNullable<Host['agent']> };

const columns: Column<Connected>[] = [
  {
    name: 'Host',
    cell: (host) => (
      <Link href={`/hosts/${host.id}`} className="font-medium hover:underline">
        {host.name}
      </Link>
    ),
  },
  { name: 'State', cell: (host) => <HostState state={host.state} /> },
  { name: 'Version', cell: ({ agent }) => agent.version },
  { name: 'Connects from', cell: ({ agent }) => agent.remoteAddress ?? 'Unknown' },
  {
    name: 'Key',
    cell: ({ agent }) => (
      <code className="text-xs whitespace-nowrap text-muted">{agent.fingerprint}</code>
    ),
  },
  { name: 'Enrolled', cell: ({ agent }) => <Time at={agent.enrolledAt} /> },
  {
    name: 'Last seen',
    cell: ({ agent }) => (agent.lastSeenAt ? <Time at={agent.lastSeenAt} /> : 'Never'),
  },
];

function Agents() {
  const can = useCan();
  const live = useLive('hosts');
  const hosts = useQuery(queries.hosts);
  const allColumns: Column<Connected>[] = can('hosts.manage', 'any')
    ? [
        ...columns,
        {
          name: 'Actions',
          quiet: true,
          className: 'md:text-right',
          cell: (host) => can('hosts.manage', host.id) && <HostActions host={host} />,
        },
      ]
    : columns;
  return (
    <>
      <PageHeader
        title="Agents"
        description="Each agent has its own key, and opens the connection to this manager itself. An agent writes its key in its log when it enrols, so you can compare the two."
      />
      <Section flush title="All agents" action={<LiveBadge state={live} />}>
        <Loaded query={hosts}>
          {(rows) => {
            const connected = rows.filter((host): host is Connected => host.agent !== null);
            return connected.length === 0 ? (
              <Empty icon={Cable} title="No agents yet">
                <Link href="/hosts" className="text-accent hover:underline">
                  Add a host
                </Link>{' '}
                to get the instructions for its agent.
              </Empty>
            ) : (
              <Table label="Agents" columns={allColumns} rows={connected} />
            );
          }}
        </Loaded>
      </Section>
    </>
  );
}

export function AgentsPage() {
  return (
    <Guard permission="hosts.read" host="any">
      <Agents />
    </Guard>
  );
}
