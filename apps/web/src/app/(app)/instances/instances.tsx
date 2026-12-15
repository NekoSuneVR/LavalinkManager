'use client';

import {
  type Group,
  type Host,
  type Instance,
  type InstanceExport,
  instanceExportSchema,
  importInstanceSchema,
  isExposed,
  saveGroupSchema,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { AudioLines, FolderTree, Plus, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { InstanceMenu } from '@/components/parts/instance-actions';
import { ConfirmExposure, hostOptions } from '@/components/parts/instance-form';
import { bindingText, InstanceState, versionText } from '@/components/parts/instance-text';
import { LiveBadge } from '@/components/parts/live-badge';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { Badge, PageHeader, Section } from '@/components/ui/display';
import { Checkbox, FormMessage, Select, SelectField, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { useLive } from '@/lib/live';
import { queries, useCan } from '@/lib/queries';

function GroupRow({ group }: { readonly group: Group }) {
  const confirm = useConfirm();
  const form = useForm(saveGroupSchema, (body) =>
    api(`/instance-groups/${group.id}`, { method: 'PATCH', body }),
  );
  const remove = useAction(
    () => api(`/instance-groups/${group.id}`, { method: 'DELETE' }),
    'Group deleted',
  );
  return (
    <li>
      <form
        noValidate
        className="flex items-end gap-2"
        onSubmit={form.submit((data) => Object.fromEntries(data))}
      >
        <TextField
          className="min-w-0 flex-1"
          label={`Name (${group.instanceCount} ${group.instanceCount === 1 ? 'instance' : 'instances'})`}
          name="name"
          defaultValue={group.name}
          error={form.errors.name ?? form.message ?? undefined}
        />
        <Button type="submit" pending={form.pending}>
          Rename
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Delete ${group.name}`}
          onClick={async () => {
            const sure = await confirm({
              title: `Delete the group ${group.name}?`,
              description: 'Its instances stay as they are, without a group.',
              action: 'Delete group',
              danger: true,
            });
            if (sure) remove.mutate();
          }}
        >
          <Trash2 />
        </Button>
      </form>
    </li>
  );
}

function Groups() {
  const groups = useQuery(queries.instanceGroups);
  // Empties the field after each new group.
  const [added, setAdded] = useState(0);
  const form = useForm(saveGroupSchema, async (body) => {
    await api('/instance-groups', { method: 'POST', body });
    setAdded(added + 1);
  });
  return (
    <div className="grid gap-5">
      <Loaded query={groups} rows={2}>
        {(items) =>
          items.length > 0 && (
            <ul className="grid gap-3">
              {items.map((group) => (
                <GroupRow key={group.id} group={group} />
              ))}
            </ul>
          )
        }
      </Loaded>
      <form
        key={added}
        noValidate
        className="flex items-end gap-2"
        onSubmit={form.submit((data) => Object.fromEntries(data))}
      >
        <TextField
          className="min-w-0 flex-1"
          label="New group"
          name="name"
          autoComplete="off"
          error={form.errors.name ?? form.message ?? undefined}
        />
        <Button type="submit" variant="primary" pending={form.pending}>
          Add group
        </Button>
      </form>
    </div>
  );
}

function ImportInstance({ hosts }: { readonly hosts: readonly Host[] }) {
  const router = useRouter();
  const [data, setData] = useState<InstanceExport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [hostId, setHostId] = useState(hosts[0]?.id ?? '');
  const [confirmExposure, setConfirmExposure] = useState(false);
  const [start, setStart] = useState(false);
  const form = useForm(importInstanceSchema, async (body) => {
    const created = await api<Instance>('/instances/import', { method: 'POST', body });
    router.push(`/instances/${created.id}`);
  });
  const read = async (file: File | undefined) => {
    setData(null);
    setProblem(null);
    if (!file) return;
    try {
      const parsed = instanceExportSchema.safeParse(JSON.parse(await file.text()));
      if (parsed.success) setData(parsed.data);
      else setProblem(parsed.error.issues[0]?.message ?? 'This file cannot be read');
    } catch {
      setProblem('This is not a settings file');
    }
  };
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((fields) => ({
        hostId,
        name: fields.get('name'),
        data,
        confirmExposure,
        start,
      }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="Settings file"
        hint="Made with “Export settings” in Lavalink Manager"
        type="file"
        accept=".json,application/json"
        className="[&_input]:h-auto [&_input]:py-1.5"
        onChange={(event) => void read(event.target.files?.[0])}
        error={problem ?? undefined}
      />
      {data && (
        <>
          <TextField
            key={data.exportedAt}
            label="Name"
            name="name"
            defaultValue={data.name}
            error={form.errors.name}
          />
          <SelectField
            label="Host"
            value={hostId}
            onValueChange={setHostId}
            options={hostOptions(hosts)}
          />
          {data.bindings.some(({ address }) => isExposed(address)) && (
            <ConfirmExposure checked={confirmExposure} onChange={setConfirmExposure} />
          )}
          <Checkbox label="Start it right away" checked={start} onCheckedChange={setStart} />
        </>
      )}
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending} disabled={!data}>
          Import
        </Button>
      </DialogActions>
    </form>
  );
}

const columns: Column<Instance>[] = [
  {
    name: 'Instance',
    cell: ({ id, name, host, group, tags }) => (
      <div className="min-w-0">
        <Link href={`/instances/${id}`} className="font-medium break-words hover:underline">
          {name}
        </Link>
        <p className="text-muted">
          {host.name}
          {group && `, ${group.name}`}
        </p>
        {tags.length > 0 && (
          <p className="mt-1 flex flex-wrap gap-1">
            {tags.map((tag) => (
              <Badge key={tag}>{tag}</Badge>
            ))}
          </p>
        )}
      </div>
    ),
  },
  { name: 'State', cell: (instance) => <InstanceState instance={instance} /> },
  {
    name: 'Version',
    cell: ({ deployed, software }) => deployed?.version ?? versionText(software),
  },
  {
    name: 'Address',
    cell: ({ deployed, bindings }) => {
      const used = deployed?.bindings ?? bindings;
      if (used.length === 0) return <span className="text-muted">None on the host</span>;
      return used.map((binding) => (
        <p key={bindingText(binding)} className="font-mono break-all">
          {bindingText(binding)}
        </p>
      ));
    },
  },
  {
    name: 'Memory',
    cell: ({ settings }) => <span className="whitespace-nowrap">{settings.memoryMb} MB</span>,
  },
  {
    name: 'Actions',
    quiet: true,
    className: 'md:text-right',
    cell: (instance) => <InstanceMenu withButtons instance={instance} />,
  },
];

const ALL = 'all';
const matches = ({ name, description, tags, host }: Instance, text: string) =>
  [name, description, host.name, ...tags].some((part) =>
    part.toLowerCase().includes(text.trim().toLowerCase()),
  );

function Instances() {
  const can = useCan();
  const live = useLive('instances', 'hosts');
  const instances = useQuery(queries.instances);
  const groups = useQuery(queries.instanceGroups);
  const hosts = useQuery({ ...queries.hosts, enabled: can('hosts.read', 'any') });
  const allowed = (hosts.data ?? []).filter(({ id }) => can('instances.manage', id));
  const [search, setSearch] = useState('');
  const [groupId, setGroupId] = useState(ALL);
  const [open, setOpen] = useState<'groups' | 'import' | null>(null);
  const close = () => {
    setOpen(null);
  };
  const isKnown = groups.data?.some(({ id }) => id === groupId) ?? false;
  const filter = isKnown ? groupId : ALL;

  return (
    <>
      <PageHeader
        title="Instances"
        description="Lavalink servers. Each one runs in a container of its own, so a change to one leaves the others alone."
      >
        {can('instances.manage') && (
          <Button
            onClick={() => {
              setOpen('groups');
            }}
          >
            <FolderTree aria-hidden />
            Groups
          </Button>
        )}
        {allowed.length > 0 && (
          <>
            <Button
              onClick={() => {
                setOpen('import');
              }}
            >
              <Upload aria-hidden />
              Import
            </Button>
            <Button asChild variant="primary">
              <Link href="/instances/new">
                <Plus aria-hidden />
                Create instance
              </Link>
            </Button>
          </>
        )}
      </PageHeader>
      <Section
        flush
        title="All instances"
        action={
          <div className="flex flex-wrap items-center gap-3">
            <LiveBadge state={live} />
            {(groups.data?.length ?? 0) > 0 && (
              <Select
                aria-label="Group"
                className="w-40"
                value={filter}
                onValueChange={setGroupId}
                options={[
                  { value: ALL, label: 'All groups' },
                  ...(groups.data ?? []).map(({ id, name }) => ({ value: id, label: name })),
                ]}
              />
            )}
            <input
              type="search"
              aria-label="Search by name, host or tag"
              placeholder="Search"
              className="h-9 w-44 rounded-lg border border-line-strong bg-surface px-3 placeholder:text-muted/80"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </div>
        }
      >
        <Loaded query={instances}>
          {(items) => {
            const rows = items.filter(
              (item) => matches(item, search) && (filter === ALL || item.group?.id === filter),
            );
            if (items.length === 0) {
              return (
                <Empty icon={AudioLines} title="No instances yet">
                  {allowed.length > 0
                    ? 'Choose “Create instance” to set up your first Lavalink server.'
                    : 'Nobody has created one that you may see.'}
                </Empty>
              );
            }
            return rows.length === 0 ? (
              <Empty icon={AudioLines} title="No instance matches" />
            ) : (
              <Table label="Instances" columns={columns} rows={rows} />
            );
          }}
        </Loaded>
      </Section>
      <Dialog open={open === 'groups'} onClose={close} title="Groups">
        <Groups />
      </Dialog>
      <Dialog
        open={open === 'import'}
        onClose={close}
        title="Import an instance"
        description="It gets a new password, and other ports if its own are taken."
      >
        <ImportInstance hosts={allowed} />
      </Dialog>
    </>
  );
}

export function InstancesPage() {
  return (
    <Guard permission="instances.read" host="any">
      <Instances />
    </Guard>
  );
}
