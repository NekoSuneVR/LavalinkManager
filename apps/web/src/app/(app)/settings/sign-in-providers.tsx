'use client';

import {
  createProviderSchema,
  OWNER_ROLE_ID,
  type Provider,
  type Role,
  updateProviderSchema,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { LogIn, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { Badge, CopyButton, Section, statusIcons } from '@/components/ui/display';
import { FormMessage, SelectField, SwitchField, TextField } from '@/components/ui/fields';
import { MenuItem, RowMenu } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { queries } from '@/lib/queries';

const kinds = { oidc: 'OpenID Connect', discord: 'Discord' };
type Kind = Provider['kind'];

function ProviderForm({
  provider,
  roles,
  onDone,
}: {
  readonly provider: Provider | null;
  readonly roles: readonly Role[];
  readonly onDone: () => void;
}) {
  const [kind, setKind] = useState<Kind>(provider?.kind ?? 'oidc');
  const form = useForm(provider ? updateProviderSchema : createProviderSchema, async (body) => {
    await api(provider ? `/sign-in-providers/${provider.id}` : '/sign-in-providers', {
      method: provider ? 'PATCH' : 'POST',
      body,
    });
    onDone();
  });
  const callback = `${location.origin}/api/v1/auth/providers/callback`;

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => {
        const secret = data.get('clientSecret');
        return {
          ...(provider ? {} : { kind }),
          name: data.get('name'),
          issuer: kind === 'oidc' ? data.get('issuer') : null,
          clientId: data.get('clientId'),
          // An empty field keeps the stored secret.
          ...(provider && !secret ? {} : { clientSecret: secret }),
          enabled: data.get('enabled') === 'on',
          allowSignup: data.get('allowSignup') === 'on',
          defaultRoleId: data.get('defaultRoleId'),
        };
      })}
    >
      <FormMessage>{form.message}</FormMessage>
      {!provider && (
        <SelectField
          label="Type"
          value={kind}
          onValueChange={(value) => {
            setKind(value === 'discord' ? 'discord' : 'oidc');
          }}
          options={[
            { value: 'oidc', label: 'OpenID Connect (Zitadel, Authentik, Keycloak and others)' },
            { value: 'discord', label: 'Discord' },
          ]}
        />
      )}
      <TextField
        label="Name"
        hint="Shown on the sign-in button"
        name="name"
        defaultValue={provider?.name}
        error={form.errors.name}
      />
      {kind === 'oidc' && (
        <TextField
          label="Issuer URL"
          name="issuer"
          type="url"
          placeholder="https://id.example.com"
          defaultValue={provider?.issuer ?? ''}
          error={form.errors.issuer && 'Enter the full address, starting with https://'}
        />
      )}
      <TextField
        label="Client ID"
        name="clientId"
        autoComplete="off"
        defaultValue={provider?.clientId}
        error={form.errors.clientId}
      />
      <TextField
        label="Client secret"
        hint={provider ? 'Leave empty to keep the stored secret' : undefined}
        name="clientSecret"
        type="password"
        autoComplete="off"
        error={form.errors.clientSecret}
      />
      <div className="grid gap-1.5">
        <p className="font-medium">Redirect URL</p>
        <p className="text-[0.8125rem] text-muted">Add this address at the provider.</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 rounded-lg bg-raised px-3 py-2 text-xs break-all select-all">
            {provider?.callbackUrl ?? callback}
          </code>
          <CopyButton value={provider?.callbackUrl ?? callback} label="Copy" />
        </div>
      </div>
      <SwitchField label="Enabled" name="enabled" defaultChecked={provider?.enabled ?? true} />
      <SwitchField
        label="Create accounts for new people"
        hint="Anyone who can sign in at this provider gets an account here. With Discord, that is everyone."
        name="allowSignup"
        defaultChecked={provider?.allowSignup ?? false}
      />
      <SelectField
        label="Role for new accounts"
        name="defaultRoleId"
        defaultValue={provider?.defaultRoleId ?? 'read-only'}
        error={form.errors.defaultRoleId}
        options={roles
          .filter((role) => role.id !== OWNER_ROLE_ID)
          .map((role) => ({ value: role.id, label: role.name }))}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          {provider ? 'Save' : 'Add provider'}
        </Button>
      </DialogActions>
    </form>
  );
}

function ProviderActions({
  provider,
  onEdit,
}: {
  readonly provider: Provider;
  readonly onEdit: () => void;
}) {
  const confirm = useConfirm();
  const remove = useAction(
    () => api(`/sign-in-providers/${provider.id}`, { method: 'DELETE' }),
    'Provider deleted',
  );
  return (
    <RowMenu label={`Actions for ${provider.name}`}>
      <MenuItem icon={Pencil} onSelect={onEdit}>
        Edit
      </MenuItem>
      <MenuItem
        icon={Trash2}
        danger
        onSelect={async () => {
          const sure = await confirm({
            title: `Delete ${provider.name}?`,
            description:
              'Nobody can sign in through it any more. People without a password lose access until you give them one.',
            action: 'Delete provider',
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

export function SignInProviders() {
  const providers = useQuery(queries.providers);
  const roles = useQuery(queries.roles);
  const [editing, setEditing] = useState<Provider | 'new' | null>(null);
  const close = () => {
    setEditing(null);
  };
  const columns: Column<Provider>[] = [
    { name: 'Name', cell: (provider) => <span className="font-medium">{provider.name}</span> },
    { name: 'Type', cell: (provider) => kinds[provider.kind] },
    {
      name: 'Status',
      cell: (provider) =>
        provider.enabled ? (
          <Badge tone="good" icon={statusIcons.ok}>
            Enabled
          </Badge>
        ) : (
          <Badge icon={statusIcons.stopped}>Disabled</Badge>
        ),
    },
    { name: 'New accounts', cell: (provider) => (provider.allowSignup ? 'Created' : 'Refused') },
    {
      name: 'Actions',
      quiet: true,
      className: 'md:text-right',
      cell: (provider) => (
        <ProviderActions
          provider={provider}
          onEdit={() => {
            setEditing(provider);
          }}
        />
      ),
    },
  ];
  return (
    <Section
      flush
      title="Sign-in providers"
      description="Let people sign in with an account they already have. Passwords keep working."
      action={
        <Button
          disabled={!roles.data}
          onClick={() => {
            setEditing('new');
          }}
        >
          <Plus aria-hidden />
          Add provider
        </Button>
      }
    >
      <Loaded query={providers} rows={2}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty icon={LogIn} title="Only passwords are in use" />
          ) : (
            <Table label="Sign-in providers" columns={columns} rows={rows} />
          )
        }
      </Loaded>
      <Dialog
        open={editing !== null}
        onClose={close}
        title={
          editing === null || editing === 'new' ? 'Add a sign-in provider' : `Edit ${editing.name}`
        }
      >
        {editing !== null && roles.data && (
          <ProviderForm
            provider={editing === 'new' ? null : editing}
            roles={roles.data}
            onDone={close}
          />
        )}
      </Dialog>
    </Section>
  );
}
