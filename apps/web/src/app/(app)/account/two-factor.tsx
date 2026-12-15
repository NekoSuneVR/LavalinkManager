'use client';

import { twoFactorEnableSchema } from '@lavalink-manager/shared';
import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { Badge, CopyButton, Section, statusIcons } from '@/components/ui/display';
import { FormMessage, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { useMe } from '@/lib/queries';

interface Setup {
  readonly secret: string;
  readonly uri: string;
}
interface Codes {
  readonly recoveryCodes: string[];
}

function Enable({
  setup,
  onEnabled,
}: {
  readonly setup: Setup;
  readonly onEnabled: (codes: string[]) => void;
}) {
  const form = useForm(twoFactorEnableSchema, async (body) => {
    const result = await api<Codes>('/account/two-factor/enable', { method: 'POST', body });
    onEnabled(result.recoveryCodes);
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => Object.fromEntries(data))}
    >
      <FormMessage>{form.message}</FormMessage>
      <div className="justify-self-center rounded-lg bg-white p-3">
        <QRCodeSVG value={setup.uri} size={176} title="QR code for your authenticator app" />
      </div>
      <div className="grid gap-1">
        <p className="text-muted">Cannot scan it? Enter this key in the app:</p>
        <code className="rounded-lg bg-raised px-3 py-2 text-xs break-all select-all">
          {setup.secret}
        </code>
      </div>
      <TextField
        label="Code from the app"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        error={form.errors.code}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Turn on
        </Button>
      </DialogActions>
    </form>
  );
}

export function TwoFactor() {
  const me = useMe();
  const confirm = useConfirm();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  const begin = useAction(async () => {
    setSetup(await api<Setup>('/account/two-factor/setup', { method: 'POST' }));
  });
  const replace = useAction(async () => {
    const result = await api<Codes>('/account/two-factor/recovery-codes', { method: 'POST' });
    setCodes(result.recoveryCodes);
  });
  const disable = useAction(
    () => api('/account/two-factor', { method: 'DELETE' }),
    'Two-factor turned off',
  );

  return (
    <Section
      title="Two-factor authentication"
      description="Asks for a code from your phone when you sign in, so a stolen password is not enough."
      action={
        me.twoFactorEnabled ? (
          <Badge tone="good" icon={statusIcons.ok}>
            On
          </Badge>
        ) : (
          <Badge tone="warn" icon={statusIcons.warning}>
            Off
          </Badge>
        )
      }
    >
      {me.twoFactorEnabled ? (
        <div className="grid gap-3">
          <p>{me.recoveryCodesLeft} recovery codes left.</p>
          <div className="flex flex-wrap gap-2">
            <Button
              pending={replace.isPending}
              onClick={async () => {
                const sure = await confirm({
                  title: 'Make new recovery codes?',
                  description: 'The old codes stop working at once.',
                  action: 'Make new codes',
                });
                if (sure) replace.mutate();
              }}
            >
              New recovery codes
            </Button>
            <Button
              variant="ghost"
              pending={disable.isPending}
              onClick={async () => {
                const sure = await confirm({
                  title: 'Turn off two-factor?',
                  description: 'Your account is then protected by your password alone.',
                  action: 'Turn off',
                  danger: true,
                });
                if (sure) disable.mutate();
              }}
            >
              Turn off
            </Button>
          </div>
        </div>
      ) : (
        <Button
          pending={begin.isPending}
          onClick={() => {
            begin.mutate();
          }}
        >
          Turn on two-factor
        </Button>
      )}
      <Dialog
        open={setup !== null}
        onClose={() => {
          setSetup(null);
        }}
        title="Turn on two-factor"
        description="Scan this with an authenticator app, then enter the code it shows."
      >
        {setup && (
          <Enable
            setup={setup}
            onEnabled={(created) => {
              setSetup(null);
              setCodes(created);
            }}
          />
        )}
      </Dialog>
      <Dialog
        keepOpen
        open={codes !== null}
        onClose={() => {
          setCodes(null);
        }}
        title="Store your recovery codes"
        description="If you lose your phone, each code signs you in once. They are shown only now."
      >
        <ul
          aria-label="Recovery codes"
          className="mb-2 grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-lg bg-raised p-4 font-mono select-text"
        >
          {codes?.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <DialogActions>
          <CopyButton value={codes?.join('\n') ?? ''} label="Copy codes" />
          <Button
            variant="primary"
            onClick={() => {
              setCodes(null);
            }}
          >
            I have stored them
          </Button>
        </DialogActions>
      </Dialog>
    </Section>
  );
}
