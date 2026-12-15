'use client';

import { setupSchema } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Loaded } from '@/components/ui/data';
import { FormMessage, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { useForm } from '@/lib/hooks';
import { queries } from '@/lib/queries';

export function SetupForm() {
  const status = useQuery(queries.setup);
  const form = useForm(setupSchema, async (body) => {
    await api('/setup', { method: 'POST', body });
    location.assign('/');
  });

  return (
    <Loaded query={status}>
      {({ required }) =>
        required ? (
          <form
            noValidate
            className="grid gap-4"
            onSubmit={form.submit((data) => Object.fromEntries(data))}
          >
            <div className="grid gap-1">
              <h1 className="text-xl font-semibold">Create the owner account</h1>
              <p className="text-muted">
                The setup code is in the log of the API. It proves that you control this server.
              </p>
            </div>
            <FormMessage>{form.message}</FormMessage>
            <TextField
              label="Setup code"
              name="code"
              autoComplete="off"
              autoFocus
              error={form.errors.code}
            />
            <TextField
              label="Your name"
              name="displayName"
              autoComplete="name"
              error={form.errors.displayName}
            />
            <TextField
              label="Username"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              error={form.errors.username}
            />
            <TextField
              label="Password"
              hint="At least 12 characters"
              name="password"
              type="password"
              autoComplete="new-password"
              error={form.errors.password}
            />
            <Button type="submit" variant="primary" pending={form.pending}>
              Create account
            </Button>
          </form>
        ) : (
          <div className="grid gap-4">
            <h1 className="text-xl font-semibold">Setup is complete</h1>
            <Button asChild variant="primary">
              <Link href="/">Open the dashboard</Link>
            </Button>
          </div>
        )
      }
    </Loaded>
  );
}
