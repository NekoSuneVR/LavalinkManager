import type { Metadata } from 'next';

import { InstancesPage } from './instances';

export const metadata: Metadata = { title: 'Instances' };

export default function Page() {
  return <InstancesPage />;
}
