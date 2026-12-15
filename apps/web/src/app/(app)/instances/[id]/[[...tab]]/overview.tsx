'use client';

import {
  changeInstancePasswordSchema,
  heapOf,
  type Instance,
  type InstanceStatus,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { useMayOperate } from '@/components/parts/instance-actions';
import {
  bindingText,
  changedText,
  ExposureBadge,
  versionText,
} from '@/components/parts/instance-text';
import { Button } from '@/components/ui/button';
import { Loaded } from '@/components/ui/data';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { Badge, CopyButton, Facts, Section, Time } from '@/components/ui/display';
import { FormMessage, TextField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { duration, megabytes } from '@/lib/format';
import { useAction, useForm } from '@/lib/hooks';
import { instanceStatusQuery, useCan } from '@/lib/queries';

interface Props {
  readonly instance: Instance;
}
type Items = (readonly [string, ReactNode])[];

const Notice = ({
  bad = false,
  children,
}: {
  readonly bad?: boolean;
  readonly children: ReactNode;
}) => (
  <div
    className={cn('rounded-xl px-5 py-3', bad ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-warn')}
  >
    {children}
  </div>
);

function Notices({ instance }: Props) {
  const mayOperate = useMayOperate();
  const { activity, deployed, host, maintenance, pending, problem } = instance;
  const apply = useAction(() =>
    api(`/instances/${instance.id}/actions`, { method: 'POST', body: { action: 'apply' } }),
  );
  return (
    <>
      {!host.online && (
        <Notice>
          {host.name} is not connected, so the manager does not know how this instance is doing. It
          may well be running.
        </Notice>
      )}
      {maintenance !== null && <Notice>In maintenance: {maintenance || 'no reason given'}</Notice>}
      {activity && (
        <div role="status" className="rounded-xl bg-accent-soft px-5 py-3 text-accent">
          {activity.message ?? 'Waiting to begin'} ({activity.progress}%)
        </div>
      )}
      {problem && !activity && (
        <Notice bad>
          <p className="break-words">{problem.message}</p>
          <p className="text-[0.8125rem]">
            <Time at={problem.at} />
          </p>
        </Notice>
      )}
      {deployed && pending.length > 0 && !activity && (
        <Notice>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>
              Not in use yet: {pending.map((part) => changedText[part]).join(', ')}. This happens at
              the next start.
            </p>
            {mayOperate(instance) && instance.state === 'running' && (
              <Button
                className="text-ink"
                pending={apply.isPending}
                onClick={() => {
                  apply.mutate();
                }}
              >
                Apply changes
              </Button>
            )}
          </div>
        </Notice>
      )}
    </>
  );
}

function ChangePassword({ instance, onDone }: Props & { readonly onDone: () => void }) {
  const form = useForm(changeInstancePasswordSchema, async (body) => {
    await api(`/instances/${instance.id}/password`, { method: 'PUT', body });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => {
        const password = data.get('password');
        return password === '' ? {} : { password };
      })}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="New password"
        hint="Leave empty to get a strong random one"
        name="password"
        type="password"
        autoComplete="new-password"
        error={form.errors.password}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Save password
        </Button>
      </DialogActions>
    </form>
  );
}

function Password({ instance }: Props) {
  const [password, setPassword] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const reveal = useAction(async () => {
    const path = `/instances/${instance.id}/password/reveal`;
    setPassword((await api<{ password: string }>(path, { method: 'POST' })).password);
  });
  return (
    <div className="mt-4 grid gap-3">
      {password !== null && (
        <code
          aria-label="Password"
          className="rounded-lg bg-raised px-3 py-2 font-mono break-all select-all"
        >
          {password}
        </code>
      )}
      <div className="flex flex-wrap gap-2">
        {password === null ? (
          <Button
            pending={reveal.isPending}
            onClick={() => {
              reveal.mutate();
            }}
          >
            <Eye aria-hidden />
            Show password
          </Button>
        ) : (
          <>
            <CopyButton value={password} label="Copy password" />
            <Button
              onClick={() => {
                setPassword(null);
              }}
            >
              <EyeOff aria-hidden />
              Hide password
            </Button>
          </>
        )}
        <Button
          onClick={() => {
            setChanging(true);
          }}
        >
          <KeyRound aria-hidden />
          Change password
        </Button>
      </div>
      <Dialog
        open={changing}
        onClose={() => {
          setChanging(false);
        }}
        title="Change the password"
        description="It is used from the next start. Every bot needs the new one then."
      >
        <ChangePassword
          instance={instance}
          onDone={() => {
            setChanging(false);
            setPassword(null);
          }}
        />
      </Dialog>
    </div>
  );
}

function Connect({ instance }: Props) {
  const can = useCan();
  const { serverPort } = instance.settings;
  const bindings = (instance.deployed?.bindings ?? instance.bindings).filter(
    ({ containerPort, protocol }) => containerPort === serverPort && protocol === 'tcp',
  );
  return (
    <Section
      title="Connect a bot"
      description="Enter these in the settings of your Lavalink client."
    >
      <Facts
        items={[
          [
            'Address',
            bindings.length === 0 ? (
              `Only inside its Docker network, at port ${serverPort}`
            ) : (
              <ul className="grid gap-1.5">
                {bindings.map((binding) => (
                  <li key={bindingText(binding)} className="flex flex-wrap items-center gap-2">
                    <span className="font-mono break-all">{bindingText(binding)}</span>
                    <ExposureBadge exposure={binding.exposure} />
                  </li>
                ))}
              </ul>
            ),
          ],
          ['Encryption', 'None. Turn off “secure” in the client.'],
        ]}
      />
      {bindings.some(({ exposure }) => exposure === 'all') && (
        <p className="mt-3 text-muted">
          From another server, use an address of {instance.host.name} instead of the one above.
        </p>
      )}
      {can('instances.manage', instance.host.id, instance.id) && <Password instance={instance} />}
    </Section>
  );
}

const stateTexts: Record<InstanceStatus['state'], string> = {
  answers: 'Lavalink answers',
  unauthorised: 'Lavalink answers, but refuses its password',
  refused: 'Lavalink does not answer yet',
  'no-answer': 'The agent cannot reach this container, so nothing is known from inside',
};

function statusFacts({ state, version, stats, sources, plugins }: InstanceStatus): Items {
  const items: Items = [['State', stateTexts[state]]];
  if (state !== 'answers') return items;
  items.push(['Version', version ?? 'Unavailable']);
  if (stats) {
    items.push(
      ['Players', `${stats.playingPlayers} playing, ${stats.players} in total`],
      ['Running for', duration(stats.uptimeMs)],
      ['Java memory', `${megabytes(stats.memoryUsed)} of ${megabytes(stats.memoryLimit)}`],
      ['Processor', `${(stats.cpuLoad * 100).toFixed(1)}%`],
    );
  }
  items.push(
    ['Sources', sources.join(', ') || 'None reported'],
    ['Plugins', plugins.map((item) => `${item.name} ${item.version}`).join(', ') || 'None'],
  );
  return items;
}

function Live({ instance }: Props) {
  const status = useQuery(instanceStatusQuery(instance.id));
  return (
    <Section flush title="Right now" description="What Lavalink says about itself.">
      <Loaded query={status} rows={3}>
        {(data) => (
          <div className="px-5 py-4">
            <Facts items={statusFacts(data)} />
          </div>
        )}
      </Loaded>
    </Section>
  );
}

const Tags = ({ tags }: { readonly tags: readonly string[] }) => (
  <span className="flex flex-wrap gap-1">
    {tags.map((tag) => (
      <Badge key={tag}>{tag}</Badge>
    ))}
  </span>
);

function aboutFacts(instance: Instance): Items {
  const { deployed, description, settings, software, tags, createdAt } = instance;
  const items: Items = [];
  if (description) items.push(['Description', description]);
  if (tags.length > 0) items.push(['Tags', <Tags key="tags" tags={tags} />]);
  items.push(
    ['Wanted version', versionText(software)],
    ['Memory', `${settings.memoryMb} MB, of which ${heapOf(settings)} MB for Java`],
    ['Processor threads', String(settings.cpus)],
  );
  if (deployed) {
    items.push(
      ['Version of the container', deployed.version],
      [
        'Image or file',
        <span key="source" className="font-mono text-xs break-all">
          {deployed.source}
        </span>,
      ],
      [
        'Container',
        <span key="name" className="font-mono break-all">
          {deployed.containerName}
        </span>,
      ],
      [
        'Set up',
        <span key="at">
          <Time at={deployed.at} />
          {!deployed.verified && ', but nobody could ask Lavalink whether it works'}
        </span>,
      ],
    );
  }
  items.push(['Created', <Time key="created" at={createdAt} />]);
  return items;
}

export function OverviewTab({ instance }: Props) {
  const isRunning = instance.state === 'running' && instance.activity === null;
  return (
    <>
      <Notices instance={instance} />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <div className="grid grid-cols-1 gap-5">
          <Connect instance={instance} />
          <Section title="About">
            <Facts items={aboutFacts(instance)} />
          </Section>
        </div>
        {isRunning && <Live instance={instance} />}
      </div>
    </>
  );
}
