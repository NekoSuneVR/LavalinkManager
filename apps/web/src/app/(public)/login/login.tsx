'use client';

import { loginSchema, twoFactorLoginSchema } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { LogIn } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';
import { Failure } from '@/components/ui/data';
import { FormMessage, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { useAction, useForm } from '@/lib/hooks';
import { queries } from '@/lib/queries';

const providerErrors: Record<string, string> = {
  not_linked: 'No account here is linked to that sign-in. Ask an administrator for an account.',
  account_disabled: 'This account is disabled.',
  invalid_flow: 'That sign-in attempt has expired. Please start again.',
};
const otherProviderError =
  'The sign-in provider did not complete the request. Please try again, or use your password.';

/** After signing in with a provider, the challenge arrives after `#`, which is never sent. */
const challengeFromAddress = () => new URLSearchParams(location.hash.slice(1)).get('challenge');
const never = () => () => undefined;

export function Login({ next, error }: { readonly next: string; readonly error: string | null }) {
  const router = useRouter();
  const setup = useQuery(queries.setup);
  const me = useQuery(queries.me);
  const providers = useQuery(queries.publicProviders);
  const fromAddress = useSyncExternalStore(never, challengeFromAddress, () => null);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [restarted, setRestarted] = useState(false);
  const current = challenge ?? (restarted ? null : fromAddress);

  useEffect(() => {
    if (setup.data?.required) router.replace('/setup');
    else if (me.isSuccess) router.replace(next);
  }, [setup.data, me.isSuccess, router, next]);

  const login = useForm(loginSchema, async (body) => {
    const result = await api<{ challenge?: string }>('/auth/login', { method: 'POST', body });
    if (result.challenge) setChallenge(result.challenge);
  });
  const start = useAction(async (id: string) => {
    const { url } = await api<{ url: string }>(`/auth/providers/${id}/start`, {
      method: 'POST',
      body: { mode: 'login' },
    });
    location.assign(url);
  });

  if (setup.isError) {
    return <Failure error={setup.error} onRetry={() => void setup.refetch()} />;
  }
  if (current !== null) {
    return (
      <TwoFactor
        challenge={current}
        onRestart={() => {
          setChallenge(null);
          setRestarted(true);
        }}
      />
    );
  }
  return (
    <div className="grid gap-5">
      <h1 className="text-xl font-semibold">Sign in</h1>
      <form
        noValidate
        className="grid gap-4"
        onSubmit={login.submit((data) => Object.fromEntries(data))}
      >
        <FormMessage>
          {login.message ?? (error && (providerErrors[error] ?? otherProviderError))}
        </FormMessage>
        <TextField
          label="Username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          error={login.errors.username}
        />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          error={login.errors.password}
        />
        <Button type="submit" variant="primary" pending={login.pending}>
          Sign in
        </Button>
      </form>
      {providers.data && providers.data.length > 0 && (
        <div className="grid gap-2 border-t pt-5">
          {providers.data.map((provider) => (
            <Button
              key={provider.id}
              pending={start.isPending && start.variables === provider.id}
              onClick={() => {
                start.mutate(provider.id);
              }}
            >
              <LogIn aria-hidden />
              Continue with {provider.name}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function TwoFactor({
  challenge,
  onRestart,
}: {
  readonly challenge: string;
  readonly onRestart: () => void;
}) {
  const form = useForm(twoFactorLoginSchema, (body) =>
    api('/auth/login/two-factor', { method: 'POST', body }),
  );
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({ challenge, code: data.get('code') }))}
    >
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold">Enter your code</h1>
        <p className="text-muted">
          Use the 6 digits from your authenticator app, or one of your recovery codes.
        </p>
      </div>
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="Two-factor code"
        name="code"
        autoComplete="one-time-code"
        autoFocus
        error={form.errors.code}
      />
      <Button type="submit" variant="primary" pending={form.pending}>
        Sign in
      </Button>
      <Button variant="ghost" onClick={onRestart}>
        Start again
      </Button>
    </form>
  );
}
