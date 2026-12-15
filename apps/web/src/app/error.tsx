'use client';

import { Button } from '@/components/ui/button';

export default function ErrorPage({ reset }: { readonly reset: () => void }) {
  return (
    <div
      role="alert"
      className="grid min-h-[60dvh] place-content-center justify-items-center gap-2 p-6 text-center"
    >
      <h1 className="text-xl font-semibold">This page stopped working</h1>
      <p className="text-muted">
        Try again. If it keeps happening, look in the browser console for details.
      </p>
      <Button className="mt-3" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
