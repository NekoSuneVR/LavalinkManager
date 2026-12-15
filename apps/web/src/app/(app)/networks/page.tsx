import type { Metadata } from 'next';

import { NetworksPage } from './networks';

export const metadata: Metadata = { title: 'Networks' };

export default function Page() {
  return <NetworksPage />;
}
