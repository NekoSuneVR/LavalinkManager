'use client';

import { createSecretSchema, replaceSecretSchema, type SecretInfo } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Ban, Plus, RefreshCw, Vault } from 'lucide-react';
import { useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { Badge, PageHeader, Section, statusIcons, Time } from '@/components/ui/display';
import { FormMessage, TextField } from '@/components/ui/fields';
import { MenuItem, RowMenu } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { queries, useCan } from '@/lib/queries';

function CreateSecret({ onDone }: { readonly onDone: () => void }) {
  const form = useForm(createSecretSchema, async (body) => {
    await api('/secrets', { method: 'POST', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => Object.fromEntries(data))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField label="Name" name="name" autoComplete="off" error={form.errors.name} />
      <TextField
        label="Value"
        name="value"
        type="password"
        autoComplete="off"
        error={form.errors.value}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Add secret
        </Button>
      </DialogActions>
    </form>
  );
}

function ReplaceSecret({
  secret,
  onDone,
}: {
  readonly secret: SecretInfo;
  readonly onDone: () => void;
}) {
  const form = useForm(replaceSecretSchema, async (body) => {
    await api(`/secrets/${secret.id}`, { method: 'PUT', body });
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
        label="New value"
        name="value"
        type="password"
        autoComplete="off"
        error={form.errors.value}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Replace value
        </Button>
      </DialogActions>
    </form>
  );
}

function SecretActions({
  secret,
  onReplace,
}: {
  readonly secret: SecretInfo;
  readonly onReplace: () => void;
}) {
  const confirm = useConfirm();
  const revoke = useAction(
    () => api(`/secrets/${secret.id}/revoke`, { method: 'POST' }),
    'Secret revoked',
  );
  if (secret.revokedAt) return null;
  return (
    <RowMenu label={`Actions for ${secret.name}`}>
      <MenuItem icon={RefreshCw} onSelect={onReplace}>
        Replace value
      </MenuItem>
      <MenuItem
        icon={Ban}
        danger
        disabled={secret.usedBy.length > 0}
        onSelect={async () => {
          const sure = await confirm({
            title: `Revoke ${secret.name}?`,
            description:
              'The stored value is erased and cannot be recovered. Also revoke it with the service that issued it.',
            action: 'Revoke secret',
            danger: true,
          });
          if (sure) revoke.mutate();
        }}
      >
        {secret.usedBy.length > 0 ? 'Revoke (in use)' : 'Revoke'}
      </MenuItem>
    </RowMenu>
  );
}

function SecretList() {
  const can = useCan();
  const secrets = useQuery(queries.secrets);
  const [open, setOpen] = useState<SecretInfo | 'new' | null>(null);
  const close = () => {
    setOpen(null);
  };
  const columns: Column<SecretInfo>[] = [
    {
      name: 'Secret',
      cell: (secret) => (
        <div>
          <p className="font-medium">{secret.name}</p>
          <code className="text-xs text-muted">{secret.hint}</code>
        </div>
      ),
    },
    { name: 'Used by', cell: (secret) => secret.usedBy.join(', ') || 'Nothing' },
    {
      name: 'Status',
      cell: (secret) =>
        secret.revokedAt ? (
          <Badge icon={statusIcons.stopped}>Revoked</Badge>
        ) : (
          <Badge tone="good" icon={statusIcons.ok}>
            Stored
          </Badge>
        ),
    },
    { name: 'Changed', cell: (secret) => <Time at={secret.updatedAt} /> },
    ...(can('secrets.manage')
      ? [
          {
            name: 'Actions',
            quiet: true,
            className: 'md:text-right',
            cell: (secret: SecretInfo) => (
              <SecretActions
                secret={secret}
                onReplace={() => {
                  setOpen(secret);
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
        title="Secrets"
        description="Passwords and tokens, encrypted in the database. A value is never shown again after you store it."
      >
        {can('secrets.manage') && (
          <Button
            variant="primary"
            onClick={() => {
              setOpen('new');
            }}
          >
            <Plus aria-hidden />
            Add secret
          </Button>
        )}
      </PageHeader>
      <Section flush title="All secrets">
        <Loaded query={secrets}>
          {(rows) =>
            rows.length === 0 ? (
              <Empty icon={Vault} title="No secrets stored yet" />
            ) : (
              <Table label="Secrets" columns={columns} rows={rows} />
            )
          }
        </Loaded>
      </Section>
      <Dialog open={open === 'new'} onClose={close} title="Add a secret">
        <CreateSecret onDone={close} />
      </Dialog>
      <Dialog
        open={open !== null && open !== 'new'}
        onClose={close}
        title={open !== null && open !== 'new' ? `Replace ${open.name}` : ''}
        description="The old value is overwritten."
      >
        {open !== null && open !== 'new' && <ReplaceSecret secret={open} onDone={close} />}
      </Dialog>
    </>
  );
}

export function Secrets() {
  return (
    <Guard permission="secrets.read">
      <SecretList />
    </Guard>
  );
}
