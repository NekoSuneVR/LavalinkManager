import type { ReactNode } from 'react';

import { Shell } from '@/components/parts/shell';

export default function AppLayout({ children }: { readonly children: ReactNode }) {
  return <Shell>{children}</Shell>;
}
