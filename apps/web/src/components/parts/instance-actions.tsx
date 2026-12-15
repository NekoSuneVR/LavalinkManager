'use client';

import {
  cloneInstanceSchema,
  type Instance,
  type InstanceAction,
  updateInstanceSchema,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import {
  Copy,
  Download,
  OctagonX,
  PackagePlus,
  PackageSearch,
  Pencil,
  Play,
  RotateCw,
  Square,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { Checkbox, FormMessage, SelectField, TextField } from '@/components/ui/fields';
import { MenuItem, MenuSeparator, RowMenu } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { queries, useCan } from '@/lib/queries';

import { hostOptions } from './instance-form';
import { actionLabels } from './instance-text';

/** Radix does not allow an empty value in a list. */
const NO_GROUP = 'none';

export function GroupField({
  value,
  onChange,
}: {
  readonly value: string | null;
  readonly onChange: (id: string | null) => void;
}) {
  const groups = useQuery(queries.instanceGroups);
  return (
    <SelectField
      label="Group"
      value={value ?? NO_GROUP}
      onValueChange={(id) => {
        onChange(id === NO_GROUP ? null : id);
      }}
      options={[
        { value: NO_GROUP, label: 'No group' },
        ...(groups.data ?? []).map(({ id, name }) => ({ value: id, label: name })),
      ]}
    />
  );
}

export const tagsOf = (text: FormDataEntryValue | null): string[] =>
  (typeof text === 'string' ? text : '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);

interface DialogProps {
  readonly instance: Instance;
  readonly onDone: () => void;
}

function EditDetails({ instance, onDone }: DialogProps) {
  const [groupId, setGroupId] = useState(instance.group?.id ?? null);
  const form = useForm(updateInstanceSchema, async (body) => {
    await api(`/instances/${instance.id}`, { method: 'PATCH', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({
        name: data.get('name'),
        description: data.get('description'),
        tags: tagsOf(data.get('tags')),
        groupId,
      }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField label="Name" name="name" defaultValue={instance.name} error={form.errors.name} />
      <TextField
        label="Description"
        name="description"
        defaultValue={instance.description}
        error={form.errors.description}
      />
      <GroupField value={groupId} onChange={setGroupId} />
      <TextField
        label="Tags"
        hint="Separated by commas"
        name="tags"
        defaultValue={instance.tags.join(', ')}
        error={form.errors.tags}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Save
        </Button>
      </DialogActions>
    </form>
  );
}

function StartMaintenance({ instance, onDone }: DialogProps) {
  const form = useForm(updateInstanceSchema, async (body) => {
    await api(`/instances/${instance.id}`, { method: 'PATCH', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({ maintenance: data.get('maintenance') }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="Reason"
        hint="Everybody who can see this instance sees it too"
        name="maintenance"
        autoComplete="off"
        error={form.errors.maintenance}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Start maintenance
        </Button>
      </DialogActions>
    </form>
  );
}

function CloneInstance({ instance, onDone }: DialogProps) {
  const can = useCan();
  const hosts = useQuery({ ...queries.hosts, enabled: can('hosts.read', 'any') });
  const allowed = (hosts.data ?? []).filter(({ id }) => can('instances.manage', id));
  const [hostId, setHostId] = useState(instance.host.id);
  const [start, setStart] = useState(true);
  const form = useForm(cloneInstanceSchema, async (body) => {
    await api(`/instances/${instance.id}/clone`, { method: 'POST', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({ name: data.get('name'), hostId, start }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField label="Name" name="name" autoComplete="off" error={form.errors.name} />
      {allowed.length > 1 && (
        <SelectField
          label="Host"
          value={hostId}
          onValueChange={setHostId}
          options={hostOptions(allowed)}
        />
      )}
      <Checkbox label="Start it right away" checked={start} onCheckedChange={setStart} />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Clone
        </Button>
      </DialogActions>
    </form>
  );
}

function DeleteInstance({
  instance,
  onDone,
  onDeleted,
}: DialogProps & { readonly onDeleted?: (() => void) | undefined }) {
  const [storage, setStorage] = useState(false);
  const isOnline = instance.host.online;
  const hasStorage = instance.settings.storage.length > 0;
  const remove = useAction(
    async () => {
      const query = isOnline ? `storage=${String(storage)}` : 'forget=true';
      await api(`/instances/${instance.id}?${query}`, { method: 'DELETE' });
      onDone();
      onDeleted?.();
    },
    isOnline ? 'Deleting the instance' : 'Instance forgotten',
  );
  return (
    <div className="grid gap-4">
      <p>
        {isOnline
          ? 'Lavalink stops, and bots that use it lose their connection. Its container, settings and password are deleted.'
          : `${instance.host.name} is not connected, so the manager can only forget this instance. Its container stays there and may keep running.`}
      </p>
      {isOnline && hasStorage && (
        <Checkbox
          label="Also delete its stored folders"
          description="This cannot be undone. Otherwise they stay on the host as Docker volumes."
          checked={storage}
          onCheckedChange={setStorage}
        />
      )}
      <DialogActions>
        <Button onClick={onDone}>Cancel</Button>
        <Button
          variant="danger"
          pending={remove.isPending}
          onClick={() => {
            remove.mutate();
          }}
        >
          {isOnline ? 'Delete instance' : 'Forget instance'}
        </Button>
      </DialogActions>
    </div>
  );
}

function useInstanceAction({ id }: Instance) {
  return useAction((action: InstanceAction) =>
    api(`/instances/${id}/actions`, { method: 'POST', body: { action } }),
  );
}

/** During maintenance, only those who may change an instance can start or stop it. */
export function useMayOperate(): (instance: Instance) => boolean {
  const can = useCan();
  return ({ id, host, maintenance }) =>
    can('instances.operate', host.id, id) &&
    (maintenance === null || can('instances.manage', host.id, id));
}

const isActive = ({ state }: Instance) => state === 'running' || state === 'restarting';

/** The actions that people need most. */
export function InstanceButtons({ instance }: { readonly instance: Instance }) {
  const run = useInstanceAction(instance);
  const mayOperate = useMayOperate();
  if (!mayOperate(instance)) return null;
  const disabled = !instance.host.online || instance.activity !== null;
  const button = (action: InstanceAction, Icon: typeof Play, primary = false) => (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      disabled={disabled}
      pending={run.isPending && run.variables === action}
      onClick={() => {
        run.mutate(action);
      }}
    >
      <Icon aria-hidden />
      {actionLabels[action]}
    </Button>
  );
  if (!isActive(instance)) return button('start', Play, true);
  return (
    <>
      {button('restart', RotateCw)}
      {button('stop', Square)}
    </>
  );
}

type Open = 'details' | 'maintenance' | 'clone' | 'delete' | null;

/** Everything else. Shows only what this person may do. */
export function InstanceMenu({
  instance,
  onDeleted,
  withButtons = false,
}: {
  readonly instance: Instance;
  readonly onDeleted?: () => void;
  /** In lists, where there is no room for the buttons. */
  readonly withButtons?: boolean;
}) {
  const can = useCan();
  const confirm = useConfirm();
  const run = useInstanceAction(instance);
  const [open, setOpen] = useState<Open>(null);
  const operate = useMayOperate()(instance);
  const manage = can('instances.manage', instance.host.id, instance.id);
  const endMaintenance = useAction(
    () => api(`/instances/${instance.id}`, { method: 'PATCH', body: { maintenance: null } }),
    'Maintenance ended',
  );
  const save = useAction(async () => {
    const data = await api<object>(`/instances/${instance.id}/export`);
    const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = `${instance.name.replace(/[^\p{L}\p{N}_-]+/gu, '-')}.lavalink.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  });
  if (!operate && !manage) return null;

  const busy = !instance.host.online || instance.activity !== null;
  const active = isActive(instance);
  const ask = async (action: InstanceAction, description: string) => {
    const sure = await confirm({
      title: `${actionLabels[action]}: ${instance.name}?`,
      description,
      action: actionLabels[action],
      danger: action === 'kill',
    });
    if (sure) run.mutate(action);
  };
  const effect = active ? 'Music stops for a moment.' : 'The instance starts as well.';
  const close = () => {
    setOpen(null);
  };
  const titles: Record<Exclude<Open, null>, string> = {
    details: `Edit ${instance.name}`,
    maintenance: `Maintenance for ${instance.name}`,
    clone: `Clone ${instance.name}`,
    delete: `${instance.host.online ? 'Delete' : 'Forget'} ${instance.name}?`,
  };
  const descriptions: Partial<Record<Exclude<Open, null>, string>> = {
    maintenance: 'Only people who may change this instance can start or stop it until you end it.',
    clone:
      'The copy gets the same settings, but its own ports and password. It is never open to the internet at first.',
  };

  return (
    <>
      <RowMenu label={`Actions for ${instance.name}`}>
        {operate && (
          <>
            {withButtons && !active && (
              <MenuItem
                icon={Play}
                disabled={busy}
                onSelect={() => {
                  run.mutate('start');
                }}
              >
                Start
              </MenuItem>
            )}
            {withButtons && active && (
              <>
                <MenuItem
                  icon={RotateCw}
                  disabled={busy}
                  onSelect={() => {
                    run.mutate('restart');
                  }}
                >
                  Restart
                </MenuItem>
                <MenuItem
                  icon={Square}
                  disabled={busy}
                  onSelect={() => {
                    run.mutate('stop');
                  }}
                >
                  Stop
                </MenuItem>
              </>
            )}
            {active && (
              <MenuItem
                icon={OctagonX}
                danger
                disabled={busy}
                onSelect={() =>
                  ask('kill', 'Lavalink gets no time to finish. Use it only if it does not react.')
                }
              >
                Force stop
              </MenuItem>
            )}
            <MenuItem
              icon={PackageSearch}
              disabled={busy}
              onSelect={() =>
                ask(
                  'rebuild',
                  `Looks for the newest version that the settings allow. ${effect} If the new version does not work, the old container comes back.`,
                )
              }
            >
              Get the newest version
            </MenuItem>
            <MenuItem
              icon={PackagePlus}
              disabled={busy || instance.deployed === null}
              onSelect={() =>
                ask(
                  'recreate',
                  `Uses the same version with the current settings. ${effect} Stored folders stay.`,
                )
              }
            >
              Make a new container
            </MenuItem>
          </>
        )}
        {manage && (
          <>
            {operate && <MenuSeparator />}
            <MenuItem
              icon={Pencil}
              onSelect={() => {
                setOpen('details');
              }}
            >
              Rename and edit
            </MenuItem>
            <MenuItem
              icon={Wrench}
              onSelect={() => {
                if (instance.maintenance === null) setOpen('maintenance');
                else endMaintenance.mutate();
              }}
            >
              {instance.maintenance === null ? 'Start maintenance' : 'End maintenance'}
            </MenuItem>
            <MenuItem
              icon={Copy}
              onSelect={() => {
                setOpen('clone');
              }}
            >
              Clone
            </MenuItem>
            <MenuItem
              icon={Download}
              onSelect={() => {
                save.mutate();
              }}
            >
              Export settings
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              icon={Trash2}
              danger
              disabled={instance.activity !== null}
              onSelect={() => {
                setOpen('delete');
              }}
            >
              {instance.host.online ? 'Delete' : 'Forget'}
            </MenuItem>
          </>
        )}
      </RowMenu>
      <Dialog
        open={open !== null}
        onClose={close}
        title={open ? titles[open] : ''}
        description={open ? descriptions[open] : undefined}
      >
        {open === 'details' && <EditDetails instance={instance} onDone={close} />}
        {open === 'maintenance' && <StartMaintenance instance={instance} onDone={close} />}
        {open === 'clone' && <CloneInstance instance={instance} onDone={close} />}
        {open === 'delete' && (
          <DeleteInstance instance={instance} onDone={close} onDeleted={onDeleted} />
        )}
      </Dialog>
    </>
  );
}
