import type { Metadata } from 'next';

import { DistributionsPage } from './distributions';

export const metadata: Metadata = { title: 'Builds and platforms' };

export default function Page() {
  return <DistributionsPage />;
}
