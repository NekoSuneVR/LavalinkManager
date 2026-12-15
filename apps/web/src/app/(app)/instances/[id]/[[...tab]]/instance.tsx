'use client';

import type { Instance } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Tabs } from 'radix-ui';
import { useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { InstanceButtons, InstanceMenu } from '@/components/parts/instance-actions';
import { InstanceState } from '@/components/parts/instance-text';
import { Loaded } from '@/components/ui/data';
import { PageHeader } from '@/components/ui/display';
import { type InstanceTab, instanceTabs } from '@/lib/instance-tabs';
import { useLive } from '@/lib/live';
import { instanceQuery, useCan } from '@/lib/queries';

import { ActivityTab } from './activity';
import { useEditor } from './editor';
import { NetworkTab } from './network';
import { OverviewTab } from './overview';
import { SettingsTab } from './settings';

const panel = 'grid grid-cols-1 gap-5 outline-none';

function Details({
  instance,
  firstTab,
}: {
  readonly instance: Instance;
  readonly firstTab: InstanceTab;
}) {
  const router = useRouter();
  const [tab, setTab] = useState(firstTab);
  // Both tabs with settings share it, and changes stay when somebody looks at another tab.
  const editor = useEditor(instance);
  return (
    <>
      <PageHeader
        title={instance.name}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <InstanceState instance={instance} />
            on {instance.host.name}
            {instance.group && `, in ${instance.group.name}`}
          </span>
        }
      >
        <InstanceButtons instance={instance} />
        <InstanceMenu
          instance={instance}
          onDeleted={() => {
            router.push('/instances');
          }}
        />
      </PageHeader>
      <Tabs.Root
        value={tab}
        onValueChange={(value) => {
          setTab(value as InstanceTab);
          // Only the address changes. Loading the page again would lose what somebody typed.
          const path = value === 'overview' ? '' : `/${value}`;
          window.history.replaceState(null, '', `/instances/${instance.id}${path}`);
        }}
        className="grid grid-cols-1 gap-5"
      >
        <Tabs.List
          aria-label="Parts of this instance"
          className="flex gap-1 overflow-x-auto overflow-y-hidden border-b"
        >
          {Object.entries(instanceTabs).map(([name, label]) => (
            <Tabs.Trigger
              key={name}
              value={name}
              className="border-b-2 border-transparent px-3 py-2 text-muted hover:text-ink data-[state=active]:border-accent data-[state=active]:font-medium data-[state=active]:text-ink"
            >
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="overview" className={panel}>
          <OverviewTab instance={instance} />
        </Tabs.Content>
        <Tabs.Content value="settings" className={panel}>
          <SettingsTab instance={instance} editor={editor} />
        </Tabs.Content>
        <Tabs.Content value="network" className={panel}>
          <NetworkTab instance={instance} editor={editor} />
        </Tabs.Content>
        <Tabs.Content value="activity" className={panel}>
          <ActivityTab instance={instance} />
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}

export function InstancePage({
  id,
  firstTab,
}: {
  readonly id: string;
  readonly firstTab: InstanceTab;
}) {
  useLive('instances', 'hosts');
  const can = useCan();
  const instance = useQuery({ ...instanceQuery(id), enabled: can('instances.read', 'any') });
  return (
    <Guard permission="instances.read" host="any">
      <Loaded query={instance}>
        {(data) => <Details key={data.id} instance={data} firstTab={firstTab} />}
      </Loaded>
    </Guard>
  );
}
