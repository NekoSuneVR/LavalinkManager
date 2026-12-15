'use client';

import { useQuery } from '@tanstack/react-query';

import { Guard } from '@/components/parts/guard';
import { Button } from '@/components/ui/button';
import { Loaded } from '@/components/ui/data';
import { Facts, PageHeader, Section } from '@/components/ui/display';
import { duration, megabytes } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { queries } from '@/lib/queries';

function SystemFacts() {
  const now = useNow();
  const system = useQuery(queries.system);
  return (
    <Loaded query={system}>
      {(info) => (
        <Facts
          items={[
            ['Version', info.version === '0.0.0' ? 'Development build' : info.version],
            ['Database', info.database === 'sqlite' ? 'SQLite' : 'PostgreSQL'],
            ['Node.js', info.node],
            ['Platform', info.platform],
            ['Running for', duration(now - info.startedAt)],
            ['Memory used by the API', megabytes(info.memoryBytes)],
            ['Encryption key', <code key="key">{info.encryption.currentKeyId}</code>],
          ]}
        />
      )}
    </Loaded>
  );
}

export function About() {
  return (
    <Guard permission="system.read">
      <PageHeader title="About" description="Details to include when you report a problem.">
        <Button asChild>
          <a href="/api/docs">API reference</a>
        </Button>
      </PageHeader>
      <Section title="This server">
        <SystemFacts />
      </Section>
    </Guard>
  );
}
