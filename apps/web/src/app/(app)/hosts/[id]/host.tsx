'use client';

import type {
  ContainerSummary,
  Host,
  HostAddress,
  HostReport,
  Resources,
  UsedPort,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Box, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

import { Guard } from '@/components/parts/guard';
import { HostActions } from '@/components/parts/host-actions';
import { dockerText, HostState } from '@/components/parts/host-text';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Badge, Facts, PageHeader, Section, statusIcons, Time } from '@/components/ui/display';
import { api } from '@/lib/api';
import { duration, fileSize } from '@/lib/format';
import { useAction, useNow } from '@/lib/hooks';
import { useLive } from '@/lib/live';
import { hostQuery, resourcesQuery, useCan } from '@/lib/queries';

const unknown = <span className="text-muted">Unavailable</span>;

function System({ report }: { readonly report: HostReport }) {
  const now = useNow();
  const { memoryAvailable, memoryTotal, storageFree, storageTotal, docker } = report;
  const items: [string, ReactNode][] = [
    ['Host name', report.hostname],
    ['System', report.os ?? unknown],
    ['Kernel', report.kernel ?? unknown],
    ['Architecture', report.architecture],
    ['Processor', `${report.cpuModel ?? 'Unknown model'}, ${report.cpuCount} threads`],
    ['Load', report.load === null ? unknown : report.load.toFixed(2)],
    [
      'Memory',
      memoryAvailable === null
        ? fileSize(memoryTotal)
        : `${fileSize(memoryAvailable)} free of ${fileSize(memoryTotal)}`,
    ],
    [
      'Storage for volumes',
      storageFree === null || storageTotal === null
        ? unknown
        : `${fileSize(storageFree)} free of ${fileSize(storageTotal)}`,
    ],
    ['Running for', duration(now - report.bootedAt)],
    ['Docker', dockerText(report)],
    ...(docker.state === 'ready'
      ? ([
          ['Docker API', docker.apiVersion],
          ['Storage driver', docker.storageDriver],
          ['Docker runs as', docker.rootless ? 'Ordinary user (rootless)' : 'Root'],
        ] as [string, ReactNode][])
      : []),
  ];
  return <Facts items={items} />;
}

const addressKinds: Record<HostAddress['kind'], string> = {
  public: 'Public',
  private: 'Private',
  tailscale: 'Tailscale',
  'link-local': 'Link-local',
  docker: 'Docker network',
};
type Row<T> = T & { readonly id: string };

const addressColumns: Column<Row<HostAddress>>[] = [
  {
    name: 'Address',
    cell: ({ address }) => <span className="font-mono break-all">{address}</span>,
  },
  { name: 'Reach', cell: ({ kind }) => addressKinds[kind] },
  { name: 'Interface', cell: (row) => row.interface },
];

function Addresses({ host, report }: { readonly host: Host; readonly report: HostReport }) {
  const rows = report.addresses
    .toSorted((a, b) => Number(a.kind === 'docker') - Number(b.kind === 'docker'))
    .map((item) => ({ ...item, id: `${item.interface} ${item.address}` }));
  const seen = host.agent?.remoteAddress;
  return (
    <Section
      flush
      title="Addresses"
      description={
        seen &&
        !rows.some((row) => row.address === seen) &&
        `The agent connects from ${seen}. If that is not listed here, the host is behind a router or proxy.`
      }
    >
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-muted">
          Unavailable. The agent has to run with the network of the host to see them.
        </p>
      ) : (
        <Table label="Addresses" columns={addressColumns} rows={rows} />
      )}
    </Section>
  );
}

const portColumns: Column<Row<UsedPort>>[] = [
  {
    name: 'Port',
    cell: ({ port, protocol }) => `${port}/${protocol}`,
  },
  {
    name: 'Address',
    cell: ({ address }) => (
      <span className="font-mono break-all">
        {address === '0.0.0.0' || address === '::' ? `${address} (all)` : address}
      </span>
    ),
  },
  { name: 'Used by', cell: ({ container }) => container ?? 'Another program' },
];

function Ports({ ports }: { readonly ports: HostReport['usedPorts'] }) {
  return (
    <Section flush title="Ports in use" description="New instances cannot use these.">
      {ports === null ? (
        <p className="px-5 py-4 text-muted">
          Unavailable. They can only be read on Linux, with the network of the host.
        </p>
      ) : (
        <div className="max-h-96 overflow-y-auto">
          <Table
            label="Ports in use"
            columns={portColumns}
            rows={ports.map((port) => ({
              ...port,
              id: `${port.protocol} ${port.address} ${port.port}`,
            }))}
          />
        </div>
      )}
    </Section>
  );
}

const Managed = ({ managed }: { readonly managed: boolean }) =>
  managed ? <Badge tone="active">Managed</Badge> : <span className="text-muted">Not managed</span>;

const containerColumns: Column<ContainerSummary>[] = [
  {
    name: 'Container',
    cell: ({ name, image }) => (
      <div className="min-w-0">
        <p className="font-medium break-all">{name}</p>
        <p className="text-xs break-all text-muted">{image}</p>
      </div>
    ),
  },
  {
    name: 'State',
    cell: ({ state, status }) => (
      <Badge
        tone={state === 'running' ? 'good' : 'neutral'}
        icon={state === 'running' ? statusIcons.ok : statusIcons.stopped}
      >
        {status || state}
      </Badge>
    ),
  },
  {
    name: 'Published ports',
    cell: ({ ports }) => {
      const published = ports.filter((port) => port.hostPort !== null);
      if (published.length === 0) return 'None';
      return published
        .map((port) => {
          const address = port.hostAddress?.includes(':')
            ? `[${port.hostAddress}]`
            : (port.hostAddress ?? '');
          return `${address}:${port.hostPort ?? ''}`;
        })
        .join(', ');
    },
  },
  { name: 'Managed', cell: ({ managed }) => <Managed managed={managed} /> },
];
const networkColumns: Column<Resources['networks'][number]>[] = [
  { name: 'Network', cell: ({ name }) => <span className="font-medium break-all">{name}</span> },
  { name: 'Driver', cell: ({ driver }) => driver },
  { name: 'Address range', cell: ({ subnets }) => subnets.join(', ') || 'None' },
  { name: 'Managed', cell: ({ managed }) => <Managed managed={managed} /> },
];
const volumeColumns: Column<Row<Resources['volumes'][number]>>[] = [
  { name: 'Volume', cell: ({ name }) => <span className="font-medium break-all">{name}</span> },
  { name: 'Driver', cell: ({ driver }) => driver },
  { name: 'Managed', cell: ({ managed }) => <Managed managed={managed} /> },
];

function ResourceTables({ id }: { readonly id: string }) {
  const resources = useQuery(resourcesQuery(id));
  const section = (
    title: string,
    description: string | undefined,
    children: (data: Resources) => ReactNode,
  ) => (
    <Section flush title={title} description={description}>
      <Loaded query={resources}>{children}</Loaded>
    </Section>
  );
  const none = (what: string) => <p className="px-5 py-4 text-muted">There are no {what}.</p>;
  return (
    <>
      {section(
        'Containers',
        'The manager only ever changes containers that it created itself.',
        ({ containers }) =>
          containers.length === 0 ? (
            <Empty icon={Box} title="No containers" />
          ) : (
            <Table label="Containers" columns={containerColumns} rows={containers} />
          ),
      )}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        {section('Networks', undefined, ({ networks }) =>
          networks.length === 0 ? (
            none('networks')
          ) : (
            <Table label="Networks" columns={networkColumns} rows={networks} />
          ),
        )}
        {section('Volumes', undefined, ({ volumes }) =>
          volumes.length === 0 ? (
            none('volumes')
          ) : (
            <Table
              label="Volumes"
              columns={volumeColumns}
              rows={volumes.map((volume) => ({ ...volume, id: volume.name }))}
            />
          ),
        )}
      </div>
    </>
  );
}

function Notice({ host }: { readonly host: Host }) {
  const { state, report, reportedAt } = host;
  const problem =
    state === 'online' && report && report.docker.state !== 'ready' ? report.docker.reason : null;
  if (state === 'online' && !problem) return null;
  return (
    <p className="rounded-xl bg-warn-soft px-5 py-3 text-warn">
      {problem ??
        {
          waiting:
            'No agent has connected yet. Choose “Connect agent” in the menu for instructions.',
          revoked:
            'The agent was shut out. Connect a new one to manage this host again. Its containers keep running.',
          offline:
            'The agent is not connected. Check that the server and the container of the agent are running.',
          online: null,
        }[state]}
      {state !== 'online' && reportedAt && (
        <>
          {' '}
          What you see below was reported <Time at={reportedAt} />.
        </>
      )}
    </p>
  );
}

function HostDetails({ host }: { readonly host: Host }) {
  const can = useCan();
  const router = useRouter();
  const { report } = host;
  const online = host.state === 'online';
  const refresh = useAction(() => api(`/hosts/${host.id}/refresh`, { method: 'POST' }));
  return (
    <>
      <PageHeader
        title={host.name}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <HostState state={host.state} />
            {host.local && 'Runs this manager'}
            {online && host.reportedAt && (
              <span>
                Reported <Time at={host.reportedAt} />
              </span>
            )}
          </span>
        }
      >
        <Button
          disabled={!online}
          pending={refresh.isPending}
          onClick={() => {
            refresh.mutate();
          }}
        >
          {!refresh.isPending && <RefreshCw aria-hidden />}
          Refresh
        </Button>
        {can('hosts.manage', host.id) && (
          <HostActions
            host={host}
            onDeleted={() => {
              router.push('/hosts');
            }}
          />
        )}
      </PageHeader>
      <Notice host={host} />
      {report && (
        <Section title="System">
          <System report={report} />
        </Section>
      )}
      {online && report?.docker.state === 'ready' && <ResourceTables id={host.id} />}
      {report && (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
          <Addresses host={host} report={report} />
          <Ports ports={report.usedPorts} />
        </div>
      )}
    </>
  );
}

export function HostPage({ id }: { readonly id: string }) {
  useLive('hosts');
  const host = useQuery(hostQuery(id));
  return (
    <Guard permission="hosts.read" host={id}>
      <Loaded query={host}>{(data) => <HostDetails host={data} />}</Loaded>
    </Guard>
  );
}
