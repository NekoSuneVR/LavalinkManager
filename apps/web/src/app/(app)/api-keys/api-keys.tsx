'use client';

import {
  type ApiKey,
  createApiKeySchema,
  type Permission,
  sessionOnlyPermissions,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { PermissionPicker } from '@/components/parts/permissions';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { CopyButton, PageHeader, Section, Time } from '@/components/ui/display';
import { FormMessage, SelectField, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { useAction, useForm, useNow } from '@/lib/hooks';
import { queries, useMe } from '@/lib/queries';

function CreateKey({ onCreated }: { readonly onCreated: (token: string) => void }) {
  const me = useMe();
  const [chosen, setChosen] = useState<Permission[]>([]);
  const form = useForm(createApiKeySchema, async (body) => {
    const { token } = await api<{ token: string }>('/api-keys', { method: 'POST', body });
    onCreated(token);
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({
        name: data.get('name'),
        expiresInDays: data.get('expires') === 'never' ? null : Number(data.get('expires')),
        permissions: chosen,
      }))}
    >
      <FormMessage>{form.errors.permissions ? null : form.message}</FormMessage>
      <TextField
        label="Name"
        hint="What will use this key, for example “Uptime monitor”"
        name="name"
        error={form.errors.name}
      />
      <SelectField
        label="Expires"
        name="expires"
        defaultValue="90"
        error={form.errors.expiresInDays}
        options={[
          { value: '30', label: 'After 30 days' },
          { value: '90', label: 'After 90 days' },
          { value: '365', label: 'After a year' },
          { value: 'never', label: 'Never' },
        ]}
      />
      <PermissionPicker
        available={me.permissions.filter((p) => !sessionOnlyPermissions.includes(p))}
        value={chosen}
        onChange={setChosen}
        error={form.errors.permissions}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Create key
        </Button>
      </DialogActions>
    </form>
  );
}

function RevokeKey({ apiKey }: { readonly apiKey: ApiKey }) {
  const confirm = useConfirm();
  const revoke = useAction(
    () => api(`/api-keys/${apiKey.id}`, { method: 'DELETE' }),
    'API key revoked',
  );
  return (
    <Button
      variant="ghost"
      className="text-bad hover:text-bad"
      pending={revoke.isPending}
      aria-label={`Revoke ${apiKey.name}`}
      onClick={async () => {
        const sure = await confirm({
          title: `Revoke ${apiKey.name}?`,
          description: 'Anything that uses this key stops working at once. This cannot be undone.',
          action: 'Revoke key',
          danger: true,
        });
        if (sure) revoke.mutate();
      }}
    >
      Revoke
    </Button>
  );
}

function Keys() {
  const me = useMe();
  const now = useNow();
  const keys = useQuery(queries.apiKeys);
  const [creating, setCreating] = useState(false);
  const [token, setToken] = useState<string | null>(null);

  const columns: Column<ApiKey>[] = [
    {
      name: 'Key',
      cell: (key) => (
        <div>
          <p className="font-medium">{key.name}</p>
          <code className="text-xs text-muted">{key.hint}</code>
        </div>
      ),
    },
    { name: 'Owner', cell: (key) => (key.userId === me.id ? 'You' : key.username) },
    { name: 'Permissions', cell: (key) => key.permissions.length },
    {
      name: 'Last used',
      cell: (key) => (key.lastUsedAt ? <Time at={key.lastUsedAt} /> : 'Never'),
    },
    {
      name: 'Expires',
      cell: (key) => {
        if (!key.expiresAt) return 'Never';
        return key.expiresAt <= now ? (
          <span className="text-bad">Expired</span>
        ) : (
          <Time at={key.expiresAt} />
        );
      },
    },
    {
      name: 'Actions',
      quiet: true,
      className: 'md:text-right',
      cell: (key) => <RevokeKey apiKey={key} />,
    },
  ];

  return (
    <>
      <PageHeader
        title="API keys"
        description={
          <>
            Let scripts use the{' '}
            <a href="/api/docs" className="text-accent hover:underline">
              API
            </a>
            . A key can never do more than its owner, and cannot manage users, keys or secrets.
          </>
        }
      >
        <Button
          variant="primary"
          onClick={() => {
            setCreating(true);
          }}
        >
          <Plus aria-hidden />
          Create key
        </Button>
      </PageHeader>
      <Section flush title="Active keys">
        <Loaded query={keys}>
          {(rows) =>
            rows.length === 0 ? (
              <Empty icon={KeyRound} title="No API keys yet">
                Create one for each script, so that you can revoke them separately.
              </Empty>
            ) : (
              <Table label="API keys" columns={columns} rows={rows} />
            )
          }
        </Loaded>
      </Section>
      <Dialog
        wide
        open={creating}
        onClose={() => {
          setCreating(false);
        }}
        title="Create an API key"
      >
        <CreateKey
          onCreated={(created) => {
            setCreating(false);
            setToken(created);
          }}
        />
      </Dialog>
      <Dialog
        keepOpen
        open={token !== null}
        onClose={() => {
          setToken(null);
        }}
        title="Copy your key now"
        description="It is shown only once. Anyone who has it can use it."
      >
        <code className="block rounded-lg bg-raised p-3 text-xs break-all select-all">{token}</code>
        <DialogActions>
          <CopyButton value={token ?? ''} label="Copy key" />
          <Button
            variant="primary"
            onClick={() => {
              setToken(null);
            }}
          >
            I have stored it
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

export function ApiKeys() {
  return (
    <Guard permission="api-keys.manage">
      <Keys />
    </Guard>
  );
}
