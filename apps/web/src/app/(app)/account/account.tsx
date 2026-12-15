'use client';

import { changePasswordSchema, updateProfileSchema } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Monitor } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Loaded } from '@/components/ui/data';
import { Badge, PageHeader, Section, Time } from '@/components/ui/display';
import { FormMessage, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { browserName } from '@/lib/format';
import { useAction, useForm } from '@/lib/hooks';
import { queries, useMe } from '@/lib/queries';

import { TwoFactor } from './two-factor';

function Profile() {
  const me = useMe();
  const form = useForm(updateProfileSchema, async (body) => {
    await api('/account', { method: 'PATCH', body });
    toast.success('Saved');
  });
  return (
    <Section title="Profile">
      <form
        noValidate
        className="grid gap-4 sm:max-w-sm"
        onSubmit={form.submit((data) => Object.fromEntries(data))}
      >
        <FormMessage>{form.message}</FormMessage>
        <TextField
          label="Name"
          hint={`You sign in as ${me.username}`}
          name="displayName"
          autoComplete="name"
          defaultValue={me.displayName}
          error={form.errors.displayName}
        />
        <Button type="submit" className="justify-self-start" pending={form.pending}>
          Save
        </Button>
      </form>
    </Section>
  );
}

const passwordFormSchema = changePasswordSchema
  .extend({ repeat: z.string() })
  .refine((value) => value.newPassword === value.repeat, {
    path: ['repeat'],
    error: 'The two passwords are different',
  });

function Password() {
  const element = useRef<HTMLFormElement>(null);
  const form = useForm(passwordFormSchema, async ({ currentPassword, newPassword }) => {
    await api('/account/password', { method: 'POST', body: { currentPassword, newPassword } });
    element.current?.reset();
    toast.success('Password changed');
  });
  return (
    <Section title="Password" description="Changing it signs you out on your other devices.">
      <form
        ref={element}
        noValidate
        className="grid gap-4 sm:max-w-sm"
        onSubmit={form.submit((data) => Object.fromEntries(data))}
      >
        <FormMessage>{form.message}</FormMessage>
        <TextField
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          error={form.errors.currentPassword}
        />
        <TextField
          label="New password"
          hint="At least 12 characters"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          error={form.errors.newPassword}
        />
        <TextField
          label="New password again"
          name="repeat"
          type="password"
          autoComplete="new-password"
          error={form.errors.repeat}
        />
        <Button type="submit" className="justify-self-start" pending={form.pending}>
          Change password
        </Button>
      </form>
    </Section>
  );
}

function Sessions() {
  const sessions = useQuery(queries.sessions);
  const end = useAction(
    (id: string) => api(`/account/sessions/${id}`, { method: 'DELETE' }),
    'Session ended',
  );
  return (
    <Section flush title="Where you are signed in">
      <Loaded query={sessions} rows={2}>
        {(rows) => (
          <ul className="divide-y">
            {rows.map((session) => (
              <li key={session.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <Monitor className="size-5 shrink-0 text-muted" aria-hidden />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{browserName(session.userAgent)}</p>
                    <p className="text-muted">
                      {session.ip}, used <Time at={session.lastUsedAt} />
                    </p>
                  </div>
                </div>
                {session.current ? (
                  <Badge tone="active">This device</Badge>
                ) : (
                  <Button
                    variant="ghost"
                    pending={end.isPending && end.variables === session.id}
                    onClick={() => {
                      end.mutate(session.id);
                    }}
                  >
                    Sign out
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </Section>
  );
}

const linkErrors: Record<string, string> = {
  already_linked: 'That account is already linked to another user here.',
  invalid_flow: 'Linking took too long. Please start again.',
};

/** Shows the result after coming back from a provider, then removes it from the address. */
function useLinkResult() {
  const router = useRouter();
  const query = useSearchParams();
  const linked = query.has('linked');
  const error = query.get('error');
  useEffect(() => {
    if (!linked && !error) return;
    // The fixed ID prevents a second message when React runs the effect twice in development.
    if (linked) toast.success('Account linked', { id: 'link' });
    else if (error) {
      toast.error(linkErrors[error] ?? 'The provider did not complete the request.', {
        id: 'link',
      });
    }
    router.replace('/account');
  }, [linked, error, router]);
}

function LinkedAccounts() {
  useLinkResult();
  const identities = useQuery(queries.identities);
  const providers = useQuery(queries.publicProviders);
  const link = useAction(async (id: string) => {
    const { url } = await api<{ url: string }>(`/auth/providers/${id}/start`, {
      method: 'POST',
      body: { mode: 'link' },
    });
    location.assign(url);
  });
  const unlink = useAction(
    (id: string) => api(`/account/identities/${id}`, { method: 'DELETE' }),
    'Account unlinked',
  );
  const linked = identities.data ?? [];
  const free = (providers.data ?? []).filter((p) => !linked.some((i) => i.providerId === p.id));
  if (linked.length === 0 && free.length === 0) return null;
  return (
    <Section
      flush
      title="Other ways to sign in"
      description="Link an account to sign in here without your password."
    >
      <ul className="divide-y">
        {linked.map((identity) => (
          <li key={identity.id} className="flex items-center justify-between gap-4 px-5 py-3">
            <div>
              <p className="font-medium">{identity.providerName}</p>
              <p className="text-muted">
                {identity.label}, linked <Time at={identity.createdAt} />
              </p>
            </div>
            <Button
              variant="ghost"
              pending={unlink.isPending && unlink.variables === identity.id}
              onClick={() => {
                unlink.mutate(identity.id);
              }}
            >
              Unlink
            </Button>
          </li>
        ))}
        {free.map((provider) => (
          <li key={provider.id} className="flex items-center justify-between gap-4 px-5 py-3">
            <p className="font-medium">{provider.name}</p>
            <Button
              pending={link.isPending && link.variables === provider.id}
              onClick={() => {
                link.mutate(provider.id);
              }}
            >
              Link
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function Account() {
  const me = useMe();
  return (
    <>
      <PageHeader title="Your account" />
      <Profile />
      {me.hasPassword && <Password />}
      <TwoFactor />
      <LinkedAccounts />
      <Sessions />
    </>
  );
}
