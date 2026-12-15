import type { Metadata } from 'next';

import { HostsPage } from './hosts';

export const metadata: Metadata = { title: 'Docker hosts' };

export default function Page() {
  return <HostsPage />;
}
