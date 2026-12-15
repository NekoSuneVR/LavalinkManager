'use client';

import { type Enrolment, type Host, saveHostSchema } from '@lavalink-manager/shared';
import { KeyRound, Pencil, ShieldX, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { FormMessage, TextField } from '@/components/ui/fields';
import { MenuItem, MenuSeparator, RowMenu } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';

import { InstallAgent } from './install-agent';

function RenameHost({ host, onDone }: { readonly host: Host; readonly onDone: () => void }) {
  const form = useForm(saveHostSchema, async (body) => {
    await api(`/hosts/${host.id}`, { method: 'PATCH', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => Object.fromEntries(data))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField label="Name" name="name" defaultValue={host.name} error={form.errors.name} />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Save
        </Button>
      </DialogActions>
    </form>
  );
}

/** Everything that can be done with a host and its agent. Needs `hosts.manage` for it. */
export function HostActions({
  host,
  onDeleted,
}: {
  readonly host: Host;
  readonly onDeleted?: () => void;
}) {
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState(false);
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const hasAgent = host.agent !== null && host.state !== 'revoked';

  const createToken = useAction(async () => {
    setEnrolment(await api<Enrolment>(`/hosts/${host.id}/enrolment`, { method: 'POST' }));
  });
  const revoke = useAction(
    () => api(`/hosts/${host.id}/revoke`, { method: 'POST' }),
    'Agent shut out',
  );
  const remove = useAction(async () => {
    await api(`/hosts/${host.id}`, { method: 'DELETE' });
    onDeleted?.();
  }, 'Host removed');

  return (
    <>
      <RowMenu label={`Actions for ${host.name}`}>
        <MenuItem
          icon={Pencil}
          onSelect={() => {
            setRenaming(true);
          }}
        >
          Rename
        </MenuItem>
        <MenuItem
          icon={KeyRound}
          onSelect={async () => {
            const sure =
              !hasAgent ||
              (await confirm({
                title: `Replace the agent on ${host.name}?`,
                description:
                  'You get a new token. The present agent keeps working until another one uses the token.',
                action: 'Make a token',
              }));
            if (sure) createToken.mutate();
          }}
        >
          {hasAgent ? 'Replace agent' : 'Connect agent'}
        </MenuItem>
        {hasAgent && (
          <MenuItem
            icon={ShieldX}
            danger
            onSelect={async () => {
              const sure = await confirm({
                title: `Shut out the agent on ${host.name}?`,
                description:
                  'It is disconnected at once and cannot come back. Containers keep running, but you cannot manage them until you connect a new agent.',
                action: 'Shut out',
                danger: true,
              });
              if (sure) revoke.mutate();
            }}
          >
            Shut out agent
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem
          icon={Trash2}
          danger
          onSelect={async () => {
            const sure = await confirm({
              title: `Remove ${host.name}?`,
              description:
                'The manager forgets this host and shuts out its agent. Nothing on the server is deleted: containers and volumes stay, and you can remove the agent there yourself.',
              action: 'Remove host',
              danger: true,
            });
            if (sure) remove.mutate();
          }}
        >
          Remove
        </MenuItem>
      </RowMenu>
      <Dialog
        open={renaming}
        onClose={() => {
          setRenaming(false);
        }}
        title={`Rename ${host.name}`}
      >
        <RenameHost
          host={host}
          onDone={() => {
            setRenaming(false);
          }}
        />
      </Dialog>
      <Dialog
        wide
        keepOpen
        open={enrolment !== null}
        onClose={() => {
          setEnrolment(null);
        }}
        title={`Connect ${host.name}`}
        description="Run this on the server itself."
      >
        {enrolment && (
          <InstallAgent
            hostId={host.id}
            enrolment={enrolment}
            onDone={() => {
              setEnrolment(null);
            }}
          />
        )}
      </Dialog>
    </>
  );
}
