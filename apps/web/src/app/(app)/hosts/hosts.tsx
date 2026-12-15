'use client';

import { type createdHostSchema, type Host, saveHostSchema } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus, Server } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';

import { Guard } from '@/components/parts/guard';
import { HostActions } from '@/components/parts/host-actions';
import { dockerText, HostState } from '@/components/parts/host-text';
import { InstallAgent } from '@/components/parts/install-agent';
import { LiveBadge } from '@/components/parts/live-badge';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { PageHeader, Section, Time } from '@/components/ui/display';
import { FormMessage, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { fileSize } from '@/lib/format';
import { useForm } from '@/lib/hooks';
import { useLive } from '@/lib/live';
import { queries, useCan } from '@/lib/queries';

type Created = z.infer<typeof createdHostSchema>;

function AddHost({ onCreated }: { readonly onCreated: (created: Created) => void }) {
  const form = useForm(saveHostSchema, async (body) => {
    onCreated(await api<Created>('/hosts', { method: 'POST', body }));
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => Object.fromEntries(data))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="Name"
        hint="How you recognise this server, for example “Frankfurt 1”"
        name="name"
        autoComplete="off"
        error={form.errors.name}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Continue
        </Button>
      </DialogActions>
    </form>
  );
}

const columns: Column<Host>[] = [
  {
    name: 'Host',
    cell: (host) => (
      <div className="min-w-0">
        <Link href={`/hosts/${host.id}`} className="font-medium hover:underline">
          {host.name}
        </Link>
        <p className="text-muted">
          {host.local ? 'Runs this manager' : (host.report?.hostname ?? 'Not connected yet')}
        </p>
      </div>
    ),
  },
  { name: 'State', cell: (host) => <HostState state={host.state} /> },
  { name: 'Docker', cell: (host) => dockerText(host.report) },
  {
    name: 'Containers',
    cell: ({ report }) =>
      report?.docker.state === 'ready'
        ? `${report.docker.runningContainers} of ${report.docker.totalContainers} running`
        : '–',
  },
  {
    name: 'Free memory',
    cell: ({ report }) =>
      report?.memoryAvailable == null
        ? '–'
        : `${fileSize(report.memoryAvailable)} of ${fileSize(report.memoryTotal)}`,
  },
  {
    name: 'Last report',
    cell: (host) => (host.reportedAt ? <Time at={host.reportedAt} /> : 'Never'),
  },
];

function Hosts() {
  const can = useCan();
  const live = useLive('hosts');
  const hosts = useQuery(queries.hosts);
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);

  const allColumns: Column<Host>[] = can('hosts.manage', 'any')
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
        title="Docker hosts"
        description="Servers that can run Lavalink. A small agent on each of them connects to this manager."
      >
        {can('hosts.manage') && (
          <Button
            variant="primary"
            onClick={() => {
              setAdding(true);
            }}
          >
            <Plus aria-hidden />
            Add host
          </Button>
        )}
      </PageHeader>
      <Section flush title="All hosts" action={<LiveBadge state={live} />}>
        <Loaded query={hosts}>
          {(rows) =>
            rows.length === 0 ? (
              <Empty icon={Server} title="No hosts yet">
                Add the first server that should run Lavalink. It needs Docker 25 or newer.
              </Empty>
            ) : (
              <Table label="Docker hosts" columns={allColumns} rows={rows} />
            )
          }
        </Loaded>
      </Section>
      <Dialog
        open={adding}
        onClose={() => {
          setAdding(false);
        }}
        title="Add a host"
      >
        <AddHost
          onCreated={(result) => {
            setAdding(false);
            setCreated(result);
          }}
        />
      </Dialog>
      <Dialog
        wide
        keepOpen
        open={created !== null}
        onClose={() => {
          setCreated(null);
        }}
        title={`Connect ${created?.host.name ?? ''}`}
        description="Run this on the server itself."
      >
        {created && (
          <InstallAgent
            hostId={created.host.id}
            enrolment={created.enrolment}
            onDone={() => {
              setCreated(null);
            }}
          />
        )}
      </Dialog>
    </>
  );
}

export function HostsPage() {
  return (
    <Guard permission="hosts.read" host="any">
      <Hosts />
    </Guard>
  );
}
