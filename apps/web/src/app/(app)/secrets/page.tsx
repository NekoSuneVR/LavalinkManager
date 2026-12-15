import type { Metadata } from 'next';

import { Secrets } from './secrets';

export const metadata: Metadata = { title: 'Secrets' };

export default function Page() {
  return <Secrets />;
}
