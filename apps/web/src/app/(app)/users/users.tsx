'use client';

import {
  createUserSchema,
  type Host,
  type HostRole,
  type Instance,
  type InstanceRole,
  resetPasswordSchema,
  type Role,
  updateUserSchema,
  type User,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Pencil, Plus, ShieldOff, Trash2, UserCheck, UserX, X } from 'lucide-react';
import { useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { Button } from '@/components/ui/button';
import { type Column, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { Badge, PageHeader, Section, statusIcons, Time } from '@/components/ui/display';
import { Checkbox, FormMessage, Select, TextField } from '@/components/ui/fields';
import { MenuItem, MenuSeparator, RowMenu } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { queries, useCan, useMe } from '@/lib/queries';

interface Scoped {
  readonly roleId: string;
  readonly on: string;
}

/** Roles that count for one thing only, such as a friend who looks after a single server. */
function ScopedRoles({
  what,
  roles,
  places,
  value,
  onChange,
}: {
  readonly what: 'host' | 'instance';
  readonly roles: readonly Role[];
  readonly places: readonly { readonly id: string; readonly name: string }[];
  readonly value: readonly Scoped[];
  readonly onChange: (value: Scoped[]) => void;
}) {
  const [firstRole] = roles;
  const [firstPlace] = places;
  if (!firstRole || !firstPlace) return null;
  const replace = (index: number, change: Partial<Scoped>) => {
    onChange(value.map((item, at) => (at === index ? { ...item, ...change } : item)));
  };
  const title = what === 'host' ? 'Host' : 'Instance';
  // The fields of hosts and instances are in the same form, so each name exists once.
  const suffix = what === 'host' ? '' : ' for an instance';
  return (
    <fieldset className="grid grid-cols-1 gap-2.5">
      <legend className="mb-2 font-medium">Roles for one {what}</legend>
      {value.map((item, index) => (
        <div key={index} className="flex items-center gap-2">
          <Select
            aria-label={`Role ${index + 1}${suffix}`}
            className="min-w-0 flex-1"
            value={item.roleId}
            onValueChange={(roleId) => {
              replace(index, { roleId });
            }}
            options={roles.map((role) => ({ value: role.id, label: role.name }))}
          />
          <span className="text-muted">on</span>
          <Select
            aria-label={`${title} ${index + 1}`}
            className="min-w-0 flex-1"
            value={item.on}
            onValueChange={(on) => {
              replace(index, { on });
            }}
            options={places.map((place) => ({ value: place.id, label: place.name }))}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Remove role ${index + 1}${suffix}`}
            onClick={() => {
              onChange(value.filter((_, at) => at !== index));
            }}
          >
            <X />
          </Button>
        </div>
      ))}
      <div>
        <Button
          onClick={() => {
            onChange([...value, { roleId: firstRole.id, on: firstPlace.id }]);
          }}
        >
          <Plus aria-hidden />
          Add role for {what === 'host' ? 'a host' : 'an instance'}
        </Button>
      </div>
    </fieldset>
  );
}

interface Roles {
  readonly hostRoles: HostRole[];
  readonly instanceRoles: InstanceRole[];
}

function LimitedRoles({
  roles,
  hosts,
  instances,
  value,
  onChange,
}: Pick<FormProps, 'roles' | 'hosts' | 'instances'> & {
  readonly value: Roles;
  readonly onChange: (value: Roles) => void;
}) {
  return (
    <>
      <ScopedRoles
        what="host"
        roles={roles}
        places={hosts}
        value={value.hostRoles.map(({ roleId, hostId }) => ({ roleId, on: hostId }))}
        onChange={(items) => {
          onChange({
            ...value,
            hostRoles: items.map(({ roleId, on }) => ({ roleId, hostId: on })),
          });
        }}
      />
      <ScopedRoles
        what="instance"
        roles={roles}
        places={instances}
        value={value.instanceRoles.map(({ roleId, instanceId }) => ({ roleId, on: instanceId }))}
        onChange={(items) => {
          const instanceRoles = items.map(({ roleId, on }) => ({ roleId, instanceId: on }));
          onChange({ ...value, instanceRoles });
        }}
      />
    </>
  );
}

function RolePicker({
  roles,
  value,
  onChange,
  error,
}: {
  readonly roles: readonly Role[];
  readonly value: readonly string[];
  readonly onChange: (value: string[]) => void;
  readonly error?: string | undefined;
}) {
  return (
    <fieldset className="grid gap-2.5">
      <legend className="mb-2 font-medium">Roles for everything</legend>
      {error && (
        <p role="alert" className="text-[0.8125rem] text-bad">
          Choose at least one role.
        </p>
      )}
      {roles.map((role) => (
        <Checkbox
          key={role.id}
          label={role.name}
          description={role.description}
          checked={value.includes(role.id)}
          onCheckedChange={(checked) => {
            onChange(checked ? [...value, role.id] : value.filter((id) => id !== role.id));
          }}
        />
      ))}
    </fieldset>
  );
}

interface FormProps {
  readonly roles: readonly Role[];
  readonly hosts: readonly Host[];
  readonly instances: readonly Instance[];
  readonly onDone: () => void;
}

function CreateUser({ roles, hosts, instances, onDone }: FormProps) {
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [limited, setLimited] = useState<Roles>({ hostRoles: [], instanceRoles: [] });
  const form = useForm(createUserSchema, async (body) => {
    await api('/users', { method: 'POST', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({ ...Object.fromEntries(data), roleIds, ...limited }))}
    >
      <FormMessage>{form.errors.roleIds ? null : form.message}</FormMessage>
      <TextField label="Name" name="displayName" error={form.errors.displayName} />
      <TextField
        label="Username"
        name="username"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={form.errors.username}
      />
      <TextField
        label="Password"
        hint="At least 12 characters. The person can change it on their account page."
        name="password"
        type="password"
        autoComplete="new-password"
        error={form.errors.password}
      />
      <RolePicker roles={roles} value={roleIds} onChange={setRoleIds} error={form.errors.roleIds} />
      <LimitedRoles
        roles={roles}
        hosts={hosts}
        instances={instances}
        value={limited}
        onChange={setLimited}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Create user
        </Button>
      </DialogActions>
    </form>
  );
}

function EditUser({ roles, hosts, instances, onDone, user }: FormProps & { readonly user: User }) {
  const me = useMe();
  const [roleIds, setRoleIds] = useState(user.roleIds);
  const [limited, setLimited] = useState<Roles>(user);
  const form = useForm(updateUserSchema, async (body) => {
    await api(`/users/${user.id}`, { method: 'PATCH', body });
    onDone();
  });
  const self = user.id === me.id;
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({
        displayName: data.get('displayName'),
        ...(self
          ? {}
          : { roleIds, hostRoles: limited.hostRoles, instanceRoles: limited.instanceRoles }),
      }))}
    >
      <FormMessage>{form.errors.roleIds ? null : form.message}</FormMessage>
      <TextField
        label="Name"
        name="displayName"
        defaultValue={user.displayName}
        error={form.errors.displayName}
      />
      {self ? (
        <p className="text-muted">You cannot change your own roles.</p>
      ) : (
        <>
          <RolePicker
            roles={roles}
            value={roleIds}
            onChange={setRoleIds}
            error={form.errors.roleIds}
          />
          <LimitedRoles
            roles={roles}
            hosts={hosts}
            instances={instances}
            value={limited}
            onChange={setLimited}
          />
        </>
      )}
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Save
        </Button>
      </DialogActions>
    </form>
  );
}

function ResetPassword({ user, onDone }: { readonly user: User; readonly onDone: () => void }) {
  const form = useForm(resetPasswordSchema, async (body) => {
    await api(`/users/${user.id}/password`, { method: 'POST', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => Object.fromEntries(data))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="New password"
        hint="At least 12 characters"
        name="password"
        type="password"
        autoComplete="new-password"
        error={form.errors.password}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Reset password
        </Button>
      </DialogActions>
    </form>
  );
}

type Open =
  { readonly kind: 'create' } | { readonly kind: 'edit' | 'password'; readonly user: User } | null;

function UserActions({
  user,
  onOpen,
}: {
  readonly user: User;
  readonly onOpen: (open: Open) => void;
}) {
  const me = useMe();
  const confirm = useConfirm();
  const self = user.id === me.id;
  const setDisabled = useAction(
    (disabled: boolean) => api(`/users/${user.id}`, { method: 'PATCH', body: { disabled } }),
    user.disabled ? 'User enabled' : 'User disabled',
  );
  const removeFactor = useAction(
    () => api(`/users/${user.id}/two-factor`, { method: 'DELETE' }),
    'Two-factor removed',
  );
  const remove = useAction(() => api(`/users/${user.id}`, { method: 'DELETE' }), 'User deleted');

  return (
    <RowMenu label={`Actions for ${user.username}`}>
      <MenuItem
        icon={Pencil}
        onSelect={() => {
          onOpen({ kind: 'edit', user });
        }}
      >
        Edit
      </MenuItem>
      {!self && (
        <>
          <MenuItem
            icon={KeyRound}
            onSelect={() => {
              onOpen({ kind: 'password', user });
            }}
          >
            Reset password
          </MenuItem>
          {user.twoFactorEnabled && (
            <MenuItem
              icon={ShieldOff}
              onSelect={async () => {
                const sure = await confirm({
                  title: `Remove two-factor from ${user.username}?`,
                  description:
                    'Do this only if you are sure who is asking. The account is then protected by its password alone.',
                  action: 'Remove two-factor',
                  danger: true,
                });
                if (sure) removeFactor.mutate();
              }}
            >
              Remove two-factor
            </MenuItem>
          )}
          <MenuItem
            icon={user.disabled ? UserCheck : UserX}
            onSelect={async () => {
              const sure =
                user.disabled ||
                (await confirm({
                  title: `Disable ${user.username}?`,
                  description:
                    'They are signed out at once, and their API keys stop working. You can enable the account again.',
                  action: 'Disable',
                  danger: true,
                }));
              if (sure) setDisabled.mutate(!user.disabled);
            }}
          >
            {user.disabled ? 'Enable' : 'Disable'}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={Trash2}
            danger
            onSelect={async () => {
              const sure = await confirm({
                title: `Delete ${user.username}?`,
                description:
                  'This also deletes their API keys and cannot be undone. Audit entries are kept.',
                action: 'Delete user',
                danger: true,
              });
              if (sure) remove.mutate();
            }}
          >
            Delete
          </MenuItem>
        </>
      )}
    </RowMenu>
  );
}

function Users() {
  const can = useCan();
  const users = useQuery(queries.users);
  const roles = useQuery(queries.roles);
  const hosts = useQuery({ ...queries.hosts, enabled: can('hosts.read', 'any') });
  const instances = useQuery({ ...queries.instances, enabled: can('instances.read', 'any') });
  const [open, setOpen] = useState<Open>(null);
  const close = () => {
    setOpen(null);
  };
  const roleName = (id: string) => roles.data?.find((role) => role.id === id)?.name ?? id;

  const hostName = (id: string) => hosts.data?.find((host) => host.id === id)?.name ?? 'a host';
  const instanceName = (id: string) =>
    instances.data?.find((instance) => instance.id === id)?.name ?? 'an instance';

  const columns: Column<User>[] = [
    {
      name: 'User',
      cell: (user) => (
        <div>
          <p className="font-medium">{user.displayName}</p>
          <p className="text-muted">{user.username}</p>
        </div>
      ),
    },
    {
      name: 'Roles',
      cell: (user) =>
        [
          ...user.roleIds.map(roleName),
          ...user.hostRoles.map(
            ({ roleId, hostId }) => `${roleName(roleId)} on ${hostName(hostId)}`,
          ),
          ...user.instanceRoles.map(
            ({ roleId, instanceId }) => `${roleName(roleId)} on ${instanceName(instanceId)}`,
          ),
        ].join(', ') || 'None',
    },
    {
      name: 'Status',
      cell: (user) =>
        user.disabled ? (
          <Badge icon={statusIcons.stopped}>Disabled</Badge>
        ) : (
          <Badge tone="good" icon={statusIcons.ok}>
            Active
          </Badge>
        ),
    },
    { name: 'Two-factor', cell: (user) => (user.twoFactorEnabled ? 'On' : 'Off') },
    {
      name: 'Last sign-in',
      cell: (user) => (user.lastLoginAt ? <Time at={user.lastLoginAt} /> : 'Never'),
    },
    ...(can('users.manage')
      ? [
          {
            name: 'Actions',
            quiet: true,
            className: 'md:text-right',
            cell: (user: User) => <UserActions user={user} onOpen={setOpen} />,
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader title="Users" description="People who can sign in, and what they may do.">
        {can('users.manage') && (
          <Button
            variant="primary"
            onClick={() => {
              setOpen({ kind: 'create' });
            }}
          >
            <Plus aria-hidden />
            Add user
          </Button>
        )}
      </PageHeader>
      <Section flush title="All users">
        <Loaded query={users}>
          {(rows) => <Table label="Users" columns={columns} rows={rows} />}
        </Loaded>
      </Section>
      <Dialog open={open?.kind === 'create'} onClose={close} title="Add a user">
        <CreateUser
          roles={roles.data ?? []}
          hosts={hosts.data ?? []}
          instances={instances.data ?? []}
          onDone={close}
        />
      </Dialog>
      <Dialog
        open={open?.kind === 'edit'}
        onClose={close}
        title={open?.kind === 'edit' ? `Edit ${open.user.username}` : ''}
      >
        {open?.kind === 'edit' && (
          <EditUser
            roles={roles.data ?? []}
            hosts={hosts.data ?? []}
            instances={instances.data ?? []}
            user={open.user}
            onDone={close}
          />
        )}
      </Dialog>
      <Dialog
        open={open?.kind === 'password'}
        onClose={close}
        title={open?.kind === 'password' ? `New password for ${open.user.username}` : ''}
        description="They are signed out everywhere. Give them the new password in a safe way."
      >
        {open?.kind === 'password' && <ResetPassword user={open.user} onDone={close} />}
      </Dialog>
    </>
  );
}

export function UsersPage() {
  return (
    <Guard permission="users.read">
      <Users />
    </Guard>
  );
}
