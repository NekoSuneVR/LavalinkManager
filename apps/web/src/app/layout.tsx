import './globals.css';

import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';

import { Providers } from '@/components/providers';

export const metadata: Metadata = {
  title: { default: 'Lavalink Manager', template: '%s · Lavalink Manager' },
  description: 'Deploy, monitor and update Lavalink servers.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f5f7f8' },
    { media: '(prefers-color-scheme: dark)', color: '#0f1619' },
  ],
};

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  // Reading a header also makes every page render per request, which the nonce needs.
  const nonce = (await headers()).get('x-nonce') ?? '';
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="font-sans antialiased">
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
