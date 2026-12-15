'use client';

import type { Permission } from '@lavalink-manager/shared';
import { Lock } from 'lucide-react';
import type { ReactNode } from 'react';

import { Empty } from '@/components/ui/data';
import { useCan } from '@/lib/queries';

/** Explains why a page is empty, instead of showing a failed request. */
export function Guard({
  permission,
  children,
}: {
  readonly permission: Permission;
  readonly children: ReactNode;
}) {
  const can = useCan();
  if (can(permission)) return children;
  return (
    <Empty icon={Lock} title="You do not have access to this page">
      Ask an administrator if you need it.
    </Empty>
  );
}
