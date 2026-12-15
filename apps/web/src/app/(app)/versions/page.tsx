import type { Metadata } from 'next';

import { VersionsPage } from './versions';

export const metadata: Metadata = { title: 'Versions' };

export default function Page() {
  return <VersionsPage />;
}
