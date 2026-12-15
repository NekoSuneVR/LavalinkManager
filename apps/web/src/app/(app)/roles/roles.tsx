'use client';

import {
  type Permission,
  permissionDescriptions,
  type Role,
  saveRoleSchema,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Check, Minus, Pencil, Plus, Trash2 } from 'lucide-react';
import { Fragment, useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { permissionGroups, PermissionPicker } from '@/components/parts/permissions';
import { Button } from '@/components/ui/button';
import { type Column, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { PageHeader, Section } from '@/components/ui/display';
import { FormMessage, TextField } from '@/components/ui/fields';
import { MenuItem, RowMenu } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { queries, useCan, useMe } from '@/lib/queries';

function RoleForm({ role, onDone }: { readonly role: Role | null; readonly onDone: () => void }) {
  const me = useMe();
  const [chosen, setChosen] = useState<Permission[]>(role?.permissions ?? []);
  const form = useForm(saveRoleSchema, async (body) => {
    await api(role ? `/roles/${role.id}` : '/roles', { method: role ? 'PUT' : 'POST', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({ ...Object.fromEntries(data), permissions: chosen }))}
    >
      <FormMessage>{form.errors.permissions ? null : form.message}</FormMessage>
      <TextField label="Name" name="name" defaultValue={role?.name} error={form.errors.name} />
      <TextField
        label="Description"
        name="description"
        defaultValue={role?.description}
        error={form.errors.description}
      />
      <PermissionPicker
        available={me.permissions}
        value={chosen}
        onChange={setChosen}
        error={form.errors.permissions}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          {role ? 'Save' : 'Create role'}
        </Button>
      </DialogActions>
    </form>
  );
}

function RoleActions({ role, onEdit }: { readonly role: Role; readonly onEdit: () => void }) {
  const confirm = useConfirm();
  const remove = useAction(() => api(`/roles/${role.id}`, { method: 'DELETE' }), 'Role deleted');
  if (role.builtIn) return null;
  return (
    <RowMenu label={`Actions for ${role.name}`}>
      <MenuItem icon={Pencil} onSelect={onEdit}>
        Edit
      </MenuItem>
      <MenuItem
        icon={Trash2}
        danger
        onSelect={async () => {
          const sure = await confirm({
            title: `Delete the role ${role.name}?`,
            description: `${role.userCount} ${role.userCount === 1 ? 'user loses' : 'users lose'} its permissions at once.`,
            action: 'Delete role',
            danger: true,
          });
          if (sure) remove.mutate();
        }}
      >
        Delete
      </MenuItem>
    </RowMenu>
  );
}

function Matrix({ roles }: { readonly roles: readonly Role[] }) {
  return (
    <div
      className="relative overflow-x-auto"
      tabIndex={0}
      role="region"
      aria-label="Permissions by role"
    >
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b text-muted">
            <th scope="col" className="sticky left-0 bg-surface px-5 py-2.5 text-left font-normal">
              Permission
            </th>
            {roles.map((role) => (
              <th key={role.id} scope="col" className="px-3 py-2.5 text-center font-normal">
                {role.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {permissionGroups.map(({ title, later, permissions }) => (
            <Fragment key={title}>
              <tr className="bg-raised/60">
                <th
                  scope="colgroup"
                  colSpan={roles.length + 1}
                  className="px-5 py-1.5 text-left font-medium"
                >
                  {title}
                  {later && (
                    <span className="font-normal text-muted"> (features not added yet)</span>
                  )}
                </th>
              </tr>
              {permissions.map((permission) => (
                <tr key={permission} className="border-t">
                  <th
                    scope="row"
                    className="sticky left-0 min-w-44 bg-surface px-5 py-2 text-left font-normal"
                  >
                    {permissionDescriptions[permission]}
                  </th>
                  {roles.map((role) => {
                    const allowed = role.permissions.includes(permission);
                    const Icon = allowed ? Check : Minus;
                    return (
                      <td key={role.id} className="px-3 py-2">
                        <Icon
                          className={
                            allowed ? 'mx-auto size-4 text-good' : 'mx-auto size-4 text-muted/50'
                          }
                          aria-hidden
                        />
                        <span className="sr-only">{allowed ? 'Allowed' : 'Not allowed'}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Roles() {
  const can = useCan();
  const roles = useQuery(queries.roles);
  const [editing, setEditing] = useState<Role | 'new' | null>(null);
  const close = () => {
    setEditing(null);
  };
  const columns: Column<Role>[] = [
    {
      name: 'Role',
      cell: (role) => (
        <div>
          <p className="font-medium">{role.name}</p>
          <p className="text-muted">{role.description}</p>
        </div>
      ),
    },
    { name: 'Type', cell: (role) => (role.builtIn ? 'Built in' : 'Custom') },
    { name: 'Permissions', cell: (role) => role.permissions.length },
    { name: 'Users', cell: (role) => role.userCount },
    ...(can('roles.manage')
      ? [
          {
            name: 'Actions',
            quiet: true,
            className: 'md:text-right',
            cell: (role: Role) => (
              <RoleActions
                role={role}
                onEdit={() => {
                  setEditing(role);
                }}
              />
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title="Roles"
        description="Each role is a set of permissions. A user with several roles has all of their permissions."
      >
        {can('roles.manage') && (
          <Button
            variant="primary"
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus aria-hidden />
            Create role
          </Button>
        )}
      </PageHeader>
      <Loaded query={roles}>
        {(rows) => (
          <>
            <Section flush title="All roles">
              <Table label="Roles" columns={columns} rows={rows} />
            </Section>
            <Section flush title="Compare permissions">
              <Matrix roles={rows} />
            </Section>
          </>
        )}
      </Loaded>
      <Dialog
        wide
        open={editing !== null}
        onClose={close}
        title={editing === null || editing === 'new' ? 'Create a role' : `Edit ${editing.name}`}
        description="You can only give permissions that you have yourself."
      >
        {editing !== null && <RoleForm role={editing === 'new' ? null : editing} onDone={close} />}
      </Dialog>
    </>
  );
}

export function RolesPage() {
  return (
    <Guard permission="users.read">
      <Roles />
    </Guard>
  );
}
