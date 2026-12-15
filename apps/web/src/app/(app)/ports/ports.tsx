'use client';

import {
  type Host,
  type HostNetwork,
  manualAddressKinds,
  type PortAllocation,
  portRangeSchema,
  saveAddressSchema,
  saveReservationSchema,
  socketText,
  type UsedPort,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { EthernetPort, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { HostChoice } from '@/components/parts/host-choice';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { PageHeader, Section, Time } from '@/components/ui/display';
import { FormMessage, SelectField, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { useLive } from '@/lib/live';
import { hostNetworkQuery, useCan } from '@/lib/queries';

type Address = HostNetwork['addresses'][number];
/** In the order in which they are shown. */
const kinds: Record<Address['kind'], string> = {
  public: 'Public',
  private: 'Private',
  tailscale: 'Tailscale',
  seen: 'Seen from the manager',
  advertised: 'For bots',
  nat: 'NAT',
  outbound: 'Outgoing',
  'link-local': 'Link-local',
  docker: 'Docker network',
};
const order = Object.keys(kinds);
const manualKinds: Record<(typeof manualAddressKinds)[number], string> = {
  advertised: 'For bots: they should use it',
  nat: 'NAT: a router translates it',
  outbound: 'Outgoing: other services see it',
};

interface FormProps {
  readonly host: Host;
  readonly onDone: () => void;
}

function AddAddress({ host, onDone }: FormProps) {
  const [kind, setKind] = useState<string>('advertised');
  const form = useForm(saveAddressSchema, async (body) => {
    await api(`/hosts/${host.id}/addresses`, { method: 'POST', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({ ...Object.fromEntries(data), kind }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="Address"
        hint="An IP address or a domain name"
        name="address"
        autoComplete="off"
        error={form.errors.address}
      />
      <SelectField
        label="What it is"
        value={kind}
        onValueChange={setKind}
        options={manualAddressKinds.map((value) => ({ value, label: manualKinds[value] }))}
      />
      <TextField label="Note" name="note" autoComplete="off" error={form.errors.note} />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Add address
        </Button>
      </DialogActions>
    </form>
  );
}

/** Text that is no number stays, so that the schema complains about it. */
const portOf = (value: FormDataEntryValue | null) =>
  typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;

function ReservePort({ host, onDone }: FormProps) {
  const [protocol, setProtocol] = useState<string>('tcp');
  const form = useForm(saveReservationSchema, async (body) => {
    await api(`/hosts/${host.id}/reservations`, { method: 'POST', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({
        ...Object.fromEntries(data),
        port: portOf(data.get('port')),
        protocol,
      }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="Port"
        name="port"
        inputMode="numeric"
        autoComplete="off"
        error={form.errors.port && 'Enter a number from 1 to 65535'}
      />
      <TextField
        label="Address"
        hint="0.0.0.0 stands for all IPv4 addresses"
        name="address"
        defaultValue="0.0.0.0"
        error={form.errors.address}
      />
      <SelectField
        label="Protocol"
        value={protocol}
        onValueChange={setProtocol}
        options={[
          { value: 'tcp', label: 'TCP' },
          { value: 'udp', label: 'UDP' },
        ]}
      />
      <TextField label="What for" name="note" autoComplete="off" error={form.errors.note} />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Reserve
        </Button>
      </DialogActions>
    </form>
  );
}

function PortRange({
  host,
  range,
  mayChange,
}: {
  readonly host: Host;
  readonly range: HostNetwork['range'];
  readonly mayChange: boolean;
}) {
  const form = useForm(portRangeSchema, (body) =>
    api(`/hosts/${host.id}/port-range`, { method: 'PUT', body }),
  );
  const endError = form.errors.to?.startsWith('The end') ? form.errors.to : 'Enter a port number';
  return (
    <Section
      title="Automatic ports"
      description="When a port is left empty, the manager takes the first free one from this range. Existing instances keep theirs."
    >
      {mayChange ? (
        <form
          noValidate
          className="flex flex-wrap items-start gap-3"
          onSubmit={form.submit((data) => ({
            from: portOf(data.get('from')),
            to: portOf(data.get('to')),
          }))}
        >
          <TextField
            className="w-36"
            label="From"
            name="from"
            inputMode="numeric"
            defaultValue={range.from}
            error={form.errors.from && 'Enter a port number'}
          />
          <TextField
            className="w-36"
            label="To"
            name="to"
            inputMode="numeric"
            defaultValue={range.to}
            error={form.errors.to && endError}
          />
          <Button type="submit" className="mt-6.5" pending={form.pending}>
            Save range
          </Button>
          <FormMessage>{form.message}</FormMessage>
        </form>
      ) : (
        <p>
          {range.from} to {range.to}
        </p>
      )}
    </Section>
  );
}

const PortText = ({ address, port, protocol }: Pick<UsedPort, 'address' | 'port' | 'protocol'>) => (
  <span className="font-mono break-all">
    {socketText(address, port)}/{protocol}
  </span>
);
const usedColumns: Column<{ readonly id: string; readonly item: UsedPort }>[] = [
  { name: 'Port', cell: ({ item }) => <PortText {...item} /> },
  { name: 'Used by', cell: ({ item }) => item.container ?? 'Another program' },
];
const addressColumns: Column<{ readonly id: string; readonly item: Address }>[] = [
  { name: 'Kind', cell: ({ item }) => kinds[item.kind] },
  {
    name: 'Address',
    cell: ({ item }) => <span className="font-mono break-all">{item.address}</span>,
  },
  { name: 'Interface or note', cell: ({ item }) => item.detail || '–' },
];
const allocationColumns: Column<PortAllocation>[] = [
  { name: 'Port', cell: (item) => <PortText {...item} /> },
  {
    name: 'For',
    cell: ({ instance, reserved, note }) => {
      if (reserved) return note ? `Reserved: ${note}` : 'Reserved';
      if (!instance) return <span className="text-muted">An instance that you may not see</span>;
      return (
        <Link href={`/instances/${instance.id}/network`} className="hover:underline">
          {instance.name}
        </Link>
      );
    },
  },
];

function HostPorts({
  host,
  network,
  choice,
}: {
  readonly host: Host;
  readonly network: HostNetwork;
  readonly choice: ReactNode;
}) {
  const can = useCan();
  const confirm = useConfirm();
  const mayChange = can('network.manage', host.id);
  const [open, setOpen] = useState<'address' | 'reservation' | null>(null);
  const close = () => {
    setOpen(null);
  };
  const remove = useAction((path: string) =>
    api(`/hosts/${host.id}/${path}`, { method: 'DELETE' }),
  );
  const removeButton = (label: string, path: string, description: string) => (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      onClick={async () => {
        const sure = await confirm({ title: `${label}?`, description, action: 'Remove' });
        if (sure) remove.mutate(path);
      }}
    >
      <X />
    </Button>
  );
  const withActions = <T,>(
    columns: readonly Column<T>[],
    cell: (row: T) => ReactNode,
  ): readonly Column<T>[] =>
    mayChange
      ? [...columns, { name: 'Actions', quiet: true, className: 'md:text-right', cell }]
      : columns;

  const addresses = network.addresses
    .toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
    .map((item) => ({ id: `${item.kind} ${item.detail} ${item.address}`, item }));
  const { usedPorts } = network;

  return (
    <>
      <Section
        flush
        title="Addresses"
        description={
          network.reportedAt ? (
            <>
              Reported <Time at={network.reportedAt} />, together with those that people added.
            </>
          ) : (
            'The agent of this host has not reported its addresses yet.'
          )
        }
        action={
          <div className="flex flex-wrap gap-2">
            {choice}
            {mayChange && (
              <Button
                onClick={() => {
                  setOpen('address');
                }}
              >
                <Plus aria-hidden />
                Add address
              </Button>
            )}
          </div>
        }
      >
        {addresses.length === 0 ? (
          <Empty icon={EthernetPort} title="No addresses known" />
        ) : (
          <Table
            label="Addresses"
            columns={withActions(
              addressColumns,
              ({ item }) =>
                item.id !== null &&
                removeButton(
                  `Remove ${item.address}`,
                  `addresses/${item.id}`,
                  'This only removes the note. Nothing on the host changes.',
                ),
            )}
            rows={addresses}
          />
        )}
      </Section>
      <PortRange
        key={`${host.id} ${network.range.from} ${network.range.to}`}
        host={host}
        range={network.range}
        mayChange={mayChange}
      />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <Section
          flush
          title="Assigned and reserved"
          action={
            mayChange && (
              <Button
                onClick={() => {
                  setOpen('reservation');
                }}
              >
                <Plus aria-hidden />
                Reserve port
              </Button>
            )
          }
        >
          {network.allocations.length === 0 ? (
            <p className="px-5 py-4 text-muted">No port is assigned on this host.</p>
          ) : (
            <Table
              label="Assigned and reserved ports"
              columns={withActions(
                allocationColumns,
                ({ id, port, reserved }) =>
                  reserved &&
                  removeButton(
                    `Release port ${port}`,
                    `reservations/${id}`,
                    'Instances can get this port again.',
                  ),
              )}
              rows={network.allocations}
            />
          )}
        </Section>
        <Section flush title="In use on the host" description="By any program, as last reported.">
          {usedPorts === null ? (
            <p className="px-5 py-4 text-muted">
              Unavailable. They can only be read on Linux, with the network of the host.
            </p>
          ) : (
            <div className="max-h-96 overflow-y-auto">
              <Table
                label="Ports in use"
                columns={usedColumns}
                rows={usedPorts.map((item) => ({
                  id: `${item.protocol} ${item.address} ${item.port}`,
                  item,
                }))}
              />
            </div>
          )}
        </Section>
      </div>
      <Dialog
        open={open === 'address'}
        onClose={close}
        title="Add an address"
        description="For addresses that the host cannot know itself. It changes nothing on the host."
      >
        <AddAddress host={host} onDone={close} />
      </Dialog>
      <Dialog
        open={open === 'reservation'}
        onClose={close}
        title="Reserve a port"
        description="No instance gets it, so it stays free for something else."
      >
        <ReservePort host={host} onDone={close} />
      </Dialog>
    </>
  );
}

function OneHost({ host, choice }: { readonly host: Host; readonly choice: ReactNode }) {
  const network = useQuery(hostNetworkQuery(host.id));
  return (
    <Loaded query={network}>
      {(data) => <HostPorts host={host} network={data} choice={choice} />}
    </Loaded>
  );
}

function Ports() {
  useLive('hosts', 'instances');
  return (
    <>
      <PageHeader
        title="Addresses and ports"
        description="Where each host can be reached, and which ports are taken."
      />
      <HostChoice>{(host, choice) => <OneHost host={host} choice={choice} />}</HostChoice>
    </>
  );
}

export function PortsPage() {
  return (
    <Guard permission="hosts.read" host="any">
      <Ports />
    </Guard>
  );
}
