import Link from 'next/link';

import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-2 p-6 text-center">
      <h1 className="text-xl font-semibold">This page does not exist</h1>
      <p className="text-muted">The address may be wrong, or the page may have moved.</p>
      <Button asChild className="mt-3">
        <Link href="/">Go to the overview</Link>
      </Button>
    </main>
  );
}
