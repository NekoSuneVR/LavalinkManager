'use client';

import { type Retention, retentionSchema } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { Guard } from '@/components/parts/guard';
import { Button } from '@/components/ui/button';
import { Loaded } from '@/components/ui/data';
import { PageHeader, Section } from '@/components/ui/display';
import { FormMessage, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { queries, useCan } from '@/lib/queries';

import { SignInProviders } from './sign-in-providers';

function RetentionForm({ value }: { readonly value: Retention }) {
  const editable = useCan()('system.manage');
  const form = useForm(retentionSchema, async (body) => {
    await api('/settings/retention', { method: 'PUT', body });
    toast.success('Saved');
  });
  const field = { type: 'number', min: 1, max: 3650, disabled: !editable } as const;
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({
        auditDays: Number(data.get('auditDays')),
        jobDays: Number(data.get('jobDays')),
      }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <div className="grid gap-4 sm:max-w-md sm:grid-cols-2">
        <TextField
          label="Audit log, in days"
          name="auditDays"
          defaultValue={value.auditDays}
          error={form.errors.auditDays}
          {...field}
        />
        <TextField
          label="Finished jobs, in days"
          name="jobDays"
          defaultValue={value.jobDays}
          error={form.errors.jobDays}
          {...field}
        />
      </div>
      {editable && (
        <Button type="submit" className="justify-self-start" pending={form.pending}>
          Save
        </Button>
      )}
    </form>
  );
}

function Encryption() {
  const can = useCan();
  const system = useQuery(queries.system);
  const rewrap = useAction(
    () => api('/secrets/rewrap', { method: 'POST' }),
    'All secrets use the current key',
  );
  return (
    <Loaded query={system} rows={2}>
      {({ encryption: { currentKeyId, secretsOnOldKeys: old } }) => (
        <div className="grid gap-3">
          <p>
            Current key: <code>{currentKeyId}</code>.{' '}
            {old === 0
              ? 'Every stored secret uses it.'
              : `${old} stored ${old === 1 ? 'secret still needs' : 'secrets still need'} an older key. Move them before you remove that key.`}
          </p>
          {old > 0 && can('encryption.manage') && (
            <Button
              className="justify-self-start"
              pending={rewrap.isPending}
              onClick={() => {
                rewrap.mutate();
              }}
            >
              Move to the current key
            </Button>
          )}
        </div>
      )}
    </Loaded>
  );
}

function Settings() {
  const can = useCan();
  const retention = useQuery(queries.retention);
  return (
    <>
      <PageHeader title="Settings" />
      <Section
        title="Keep records for"
        description="Older records are deleted every night at 03:30, server time."
      >
        <Loaded query={retention} rows={2}>
          {(value) => <RetentionForm value={value} />}
        </Loaded>
      </Section>
      {can('system.manage') && <SignInProviders />}
      <Section
        title="Encryption"
        description="Stored secrets are encrypted with a key that is kept outside the database."
      >
        <Encryption />
      </Section>
    </>
  );
}

export function SettingsPage() {
  return (
    <Guard permission="system.read">
      <Settings />
    </Guard>
  );
}
