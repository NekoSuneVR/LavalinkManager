import type { ReactNode } from 'react';

import { Mark } from '@/components/parts/brand';

export default function PublicLayout({ children }: { readonly children: ReactNode }) {
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-sm content-center gap-6 px-5 py-10">
      <div className="flex items-center gap-3">
        <Mark />
        <span className="text-base font-semibold">Lavalink Manager</span>
      </div>
      {children}
    </main>
  );
}
