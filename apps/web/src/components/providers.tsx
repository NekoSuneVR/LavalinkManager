'use client';

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider, useTheme } from 'next-themes';
import { type ReactNode, useState } from 'react';
import { Toaster } from 'sonner';

import { ConfirmProvider } from '@/components/ui/dialog';
import { ApiError } from '@/lib/api';
import { queries } from '@/lib/queries';

function createClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        // Only a lost connection is worth repeating. Other errors would give the same answer.
        retry: (count, error) =>
          count < 2 && error instanceof ApiError && error.code === 'unreachable',
      },
    },
    queryCache: new QueryCache({
      onError: (error, query) => {
        // The session ended. Loading the account again makes the shell go to the sign-in page.
        const signedOut = error instanceof ApiError && error.code === 'unauthenticated';
        if (signedOut && query.queryKey[0] !== 'me') {
          void client.invalidateQueries({ queryKey: queries.me.queryKey });
        }
      },
    }),
    mutationCache: new MutationCache({
      // Every change can appear in several places, such as the audit log, so refresh what is shown.
      onSuccess: () => client.invalidateQueries(),
    }),
  });
  return client;
}

function Toasts() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
      position="bottom-right"
      closeButton
      toastOptions={{
        style: { background: 'var(--surface)', color: 'var(--ink)', borderColor: 'var(--line)' },
      }}
    />
  );
}

export function Providers({
  nonce,
  children,
}: {
  readonly nonce: string;
  readonly children: ReactNode;
}) {
  const [client] = useState(createClient);
  return (
    <ThemeProvider attribute="class" disableTransitionOnChange nonce={nonce}>
      <QueryClientProvider client={client}>
        <ConfirmProvider>{children}</ConfirmProvider>
        <Toasts />
      </QueryClientProvider>
    </ThemeProvider>
  );
}
