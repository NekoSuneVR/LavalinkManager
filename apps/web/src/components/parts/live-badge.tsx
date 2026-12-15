'use client';

import { Badge, statusIcons } from '@/components/ui/display';
import type { LiveState } from '@/lib/live';

export function LiveBadge({ state }: { readonly state: LiveState }) {
  if (state === 'live') {
    return (
      <Badge tone="good" icon={statusIcons.ok}>
        Live
      </Badge>
    );
  }
  return state === 'connecting' ? (
    <Badge icon={statusIcons.working} spin>
      Connecting
    </Badge>
  ) : (
    <Badge tone="warn" icon={statusIcons.warning}>
      Live updates unavailable
    </Badge>
  );
}
