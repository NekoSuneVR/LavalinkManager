import type { Metadata } from 'next';

import { NewInstancePage } from './new-instance';

export const metadata: Metadata = { title: 'Create instance' };

export default function Page() {
  return <NewInstancePage />;
}
