'use client';

import type { Connectivity, Instance } from '@lavalink-manager/shared';
import { useMutation } from '@tanstack/react-query';
import { PlugZap } from 'lucide-react';

import { useMayOperate } from '@/components/parts/instance-actions';
import { NetworkPart } from '@/components/parts/instance-form';
import { bindingText, ExposureBadge } from '@/components/parts/instance-text';
import { Button } from '@/components/ui/button';
import { type Column, Table } from '@/components/ui/data';
import { Badge, Section, statusIcons, Time, type Tone } from '@/components/ui/display';
import { FormMessage } from '@/components/ui/fields';
import { api, messageOf } from '@/lib/api';
import { useCan } from '@/lib/queries';

import { type Editor, ReadOnlyNote, SaveBar } from './editor';

type Result = Connectivity['results'][number];
const outcomes: Record<
  Result['outcome'],
  { readonly label: string; readonly tone: Tone; readonly icon: keyof typeof statusIcons }
> = {
  reachable: { label: 'Works', tone: 'good', icon: 'ok' },
  refused: { label: 'Refused', tone: 'bad', icon: 'failed' },
  'no-answer': { label: 'No answer', tone: 'warn', icon: 'warning' },
  unauthorised: { label: 'Wrong password', tone: 'bad', icon: 'failed' },
  'not-tested': { label: 'Not tested', tone: 'neutral', icon: 'waiting' },
};
const columns: Column<Result & { readonly id: string }>[] = [
  {
    name: 'Tried',
    cell: ({ target }) => <span className="font-mono break-all">{target}</span>,
  },
  { name: 'From', cell: ({ from }) => (from === 'host' ? 'The agent' : 'The manager') },
  {
    name: 'Result',
    cell: ({ outcome }) => {
      const { label, tone, icon } = outcomes[outcome];
      return (
        <Badge tone={tone} icon={statusIcons[icon]}>
          {label}
        </Badge>
      );
    },
  },
  { name: 'Meaning', cell: ({ explanation }) => explanation },
];

function ConnectionTest({ instance }: { readonly instance: Instance }) {
  const mayOperate = useMayOperate();
  const test = useMutation({
    mutationFn: () =>
      api<Connectivity>(`/instances/${instance.id}/connectivity`, { method: 'POST' }),
  });
  const { data } = test;
  return (
    <Section
      flush={data !== undefined}
      title="Connection test"
      description="Tries the ports that are in use now, and looks for what could be in the way."
      action={
        <Button
          pending={test.isPending}
          disabled={instance.state !== 'running' || !mayOperate(instance)}
          onClick={() => {
            test.mutate();
          }}
        >
          <PlugZap aria-hidden />
          Test connections
        </Button>
      }
    >
      {test.isError && <FormMessage>{messageOf(test.error)}</FormMessage>}
      {!data && !test.isError && (
        <p className="text-muted">
          {instance.state === 'running' ? 'Not tested yet.' : 'The instance has to run for this.'}
        </p>
      )}
      {data && (
        <>
          <Table
            label="Connection test"
            columns={columns}
            rows={data.results.map((item, index) => ({ ...item, id: String(index) }))}
          />
          <ul className="grid gap-2 border-t px-5 py-4">
            {data.findings.map(({ level, text }) => (
              <li key={text} className="flex items-start gap-2">
                <Badge
                  tone={level === 'warning' ? 'warn' : 'neutral'}
                  icon={statusIcons[level === 'warning' ? 'warning' : 'ok']}
                >
                  {level === 'warning' ? 'Careful' : 'Good to know'}
                </Badge>
                <span className="min-w-0 pt-0.5">{text}</span>
              </li>
            ))}
            <li className="text-muted">
              Tested <Time at={data.checkedAt} />
            </li>
          </ul>
        </>
      )}
    </Section>
  );
}

export function NetworkTab({
  instance,
  editor,
}: {
  readonly instance: Instance;
  readonly editor: Editor;
}) {
  const can = useCan();
  const mayChange = editor.mayEdit && can('network.manage', instance.host.id, instance.id);
  const inUse = instance.deployed?.bindings ?? [];
  return (
    <>
      <Section title="In use now">
        {inUse.length === 0 ? (
          <p className="text-muted">No port of the host leads to this instance.</p>
        ) : (
          <ul className="grid gap-2">
            {inUse.map((binding) => (
              <li key={bindingText(binding)} className="flex flex-wrap items-center gap-2">
                <span className="font-mono break-all">{bindingText(binding)}</span>
                <span className="text-muted">to port {binding.containerPort}</span>
                <ExposureBadge exposure={binding.exposure} />
              </li>
            ))}
          </ul>
        )}
      </Section>
      {!mayChange && (
        <ReadOnlyNote>
          You can look at the network, but not change it. Ask an administrator for that.
        </ReadOnlyNote>
      )}
      <fieldset disabled={!mayChange} className="grid min-w-0 grid-cols-1 gap-5">
        <Section
          title="Network settings"
          description="Changing them needs a new container. The manager makes it when you apply them, and brings the old one back if that fails."
        >
          <NetworkPart {...editor.part} hostId={instance.host.id} />
        </Section>
      </fieldset>
      <SaveBar instance={instance} editor={editor} />
      <ConnectionTest instance={instance} />
    </>
  );
}
