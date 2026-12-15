import type { Metadata } from 'next';

import { PortsPage } from './ports';

export const metadata: Metadata = { title: 'Addresses and ports' };

export default function Page() {
  return <PortsPage />;
}
