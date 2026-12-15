'use client';

import { type Host, type ManagedNetwork, saveNetworkSchema } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Network, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { HostChoice } from '@/components/parts/host-choice';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { PageHeader, Section } from '@/components/ui/display';
import { Checkbox, FormMessage, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { useLive } from '@/lib/live';
import { managedNetworksQuery, useCan } from '@/lib/queries';

function CreateNetwork({ host, onDone }: { readonly host: Host; readonly onDone: () => void }) {
  const [ipv6, setIpv6] = useState(false);
  const form = useForm(saveNetworkSchema, async (body) => {
    await api(`/hosts/${host.id}/networks`, { method: 'POST', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({ ...Object.fromEntries(data), ipv6 }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="Name"
        hint="For example “music”"
        name="name"
        autoComplete="off"
        error={form.errors.name}
      />
      <TextField
        label="Address range"
        hint="Such as 172.30.0.0/24. Needed for fixed addresses. Leave empty to let Docker choose."
        name="subnet"
        autoComplete="off"
        error={form.errors.subnet}
      />
      <TextField
        label="Gateway"
        hint="Leave empty for the first address of the range"
        name="gateway"
        autoComplete="off"
        error={form.errors.gateway}
      />
      <TextField
        label="Address for outgoing connections"
        hint="An IPv4 address of the host. Leave empty to let the host decide."
        name="outboundIpv4"
        autoComplete="off"
        error={form.errors.outboundIpv4}
      />
      <Checkbox label="Also use IPv6" checked={ipv6} onCheckedChange={setIpv6} />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Create network
        </Button>
      </DialogActions>
    </form>
  );
}

const columns: Column<ManagedNetwork>[] = [
  { name: 'Name', cell: ({ name }) => <span className="font-medium break-all">{name}</span> },
  { name: 'Address range', cell: ({ subnet }) => subnet ?? 'Chosen by Docker' },
  { name: 'Gateway', cell: ({ gateway }) => gateway ?? 'Automatic' },
  { name: 'IPv6', cell: ({ ipv6 }) => (ipv6 ? 'Yes' : 'No') },
  { name: 'Outgoing address', cell: ({ outboundIpv4 }) => outboundIpv4 ?? 'That of the host' },
  {
    name: 'Instances',
    cell: ({ instances }) =>
      instances.length === 0
        ? 'None'
        : instances.map(({ id, name }) => (
            <p key={id}>
              <Link href={`/instances/${id}/network`} className="hover:underline">
                {name}
              </Link>
            </p>
          )),
  },
];

function HostNetworks({ host, choice }: { readonly host: Host; readonly choice: ReactNode }) {
  const can = useCan();
  const confirm = useConfirm();
  const networks = useQuery(managedNetworksQuery(host.id));
  const mayChange = can('network.manage', host.id);
  const isOffline = host.state !== 'online';
  const [creating, setCreating] = useState(false);
  const close = () => {
    setCreating(false);
  };
  const remove = useAction(
    (id: string) => api(`/hosts/${host.id}/networks/${id}`, { method: 'DELETE' }),
    'Network deleted',
  );
  const actions: Column<ManagedNetwork> = {
    name: 'Actions',
    quiet: true,
    className: 'md:text-right',
    cell: ({ id, name }) => (
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Delete ${name}`}
        disabled={isOffline}
        onClick={async () => {
          const sure = await confirm({
            title: `Delete the network ${name}?`,
            description: 'This works only while no instance uses it.',
            action: 'Delete network',
            danger: true,
          });
          if (sure) remove.mutate(id);
        }}
      >
        <Trash2 />
      </Button>
    ),
  };
  return (
    <>
      <Section
        flush
        title="Networks made here"
        description="Others are listed on the page of the host. The manager never changes them."
        action={
          <div className="flex flex-wrap gap-2">
            {choice}
            {mayChange && (
              <Button
                variant="primary"
                disabled={isOffline}
                onClick={() => {
                  setCreating(true);
                }}
              >
                <Plus aria-hidden />
                Create network
              </Button>
            )}
          </div>
        }
      >
        <Loaded query={networks}>
          {(items) =>
            items.length === 0 ? (
              <Empty icon={Network} title="No networks yet">
                You need one for fixed addresses, for other names, or to connect instances with
                other containers.
              </Empty>
            ) : (
              <Table
                label="Networks"
                columns={mayChange ? [...columns, actions] : columns}
                rows={items}
              />
            )
          }
        </Loaded>
      </Section>
      <Dialog open={creating} onClose={close} title={`Create a network on ${host.name}`}>
        <CreateNetwork host={host} onDone={close} />
      </Dialog>
    </>
  );
}

function Networks() {
  useLive('hosts', 'instances');
  return (
    <>
      <PageHeader
        title="Networks"
        description="Docker networks of your own. Most instances work well without one."
      />
      <HostChoice>{(host, choice) => <HostNetworks host={host} choice={choice} />}</HostChoice>
    </>
  );
}

export function NetworksPage() {
  return (
    <Guard permission="hosts.read" host="any">
      <Networks />
    </Guard>
  );
}
