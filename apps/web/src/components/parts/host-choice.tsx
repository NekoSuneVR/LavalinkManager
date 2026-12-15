'use client';

import type { Host } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Server } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { Empty, Loaded } from '@/components/ui/data';
import { Section } from '@/components/ui/display';
import { Select } from '@/components/ui/fields';
import { queries } from '@/lib/queries';

/** For pages that show one host at a time. */
export function HostChoice({
  children,
}: {
  /** Gets the list to choose another host, to place it where it fits. */
  readonly children: (host: Host, choice: ReactNode) => ReactNode;
}) {
  const hosts = useQuery(queries.hosts);
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <Loaded query={hosts}>
      {(items) => {
        const host = items.find(({ id }) => id === chosen) ?? items[0];
        if (!host) {
          return (
            <Section flush title="Hosts">
              <Empty icon={Server} title="No hosts yet">
                Add a server on the page “Docker hosts” first.
              </Empty>
            </Section>
          );
        }
        return children(
          host,
          <Select
            aria-label="Host"
            className="w-56"
            value={host.id}
            onValueChange={setChosen}
            options={items.map(({ id, name }) => ({ value: id, label: name }))}
          />,
        );
      }}
    </Loaded>
  );
}
