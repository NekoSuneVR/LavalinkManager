'use client';

import {
  checkInstanceSchema,
  createInstanceSchema,
  defaultBindings,
  defaultSettings,
  type Host,
  type Instance,
  softwareSchema,
} from '@lavalink-manager/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Server } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { GroupField, tagsOf } from '@/components/parts/instance-actions';
import {
  CheckResult,
  ConfirmExposure,
  hostOptions,
  JavaPart,
  NetworkPart,
  ProxyPart,
  ResourcesPart,
  SoftwarePart,
  StoragePart,
  useAddressOptions,
} from '@/components/parts/instance-form';
import { Button } from '@/components/ui/button';
import { Empty, Failure, Loaded, Loading } from '@/components/ui/data';
import { PageHeader, Section } from '@/components/ui/display';
import { Checkbox, Choices, FormMessage, SelectField, TextField } from '@/components/ui/fields';
import { api, messageOf } from '@/lib/api';
import { useSettled } from '@/lib/hooks';
import { type Draft, errorFinder, type ErrorOf, fromDraft, toDraft } from '@/lib/instance-draft';
import { instanceCheckQuery, queries, useCan } from '@/lib/queries';

interface Form {
  readonly hostId: string;
  readonly name: string;
  readonly description: string;
  readonly groupId: string | null;
  readonly tags: string;
  readonly password: string;
  readonly proxyPassword: string;
  readonly start: boolean;
  readonly confirmExposure: boolean;
  readonly draft: Draft;
}

const toRequest = ({ draft, password, proxyPassword, tags, ...form }: Form) => ({
  ...form,
  ...fromDraft(draft),
  tags: tagsOf(tags),
  password: password === '' ? undefined : password,
  proxyPassword: draft.useProxy && proxyPassword !== '' ? proxyPassword : null,
});

const sizes = [
  { value: '512', label: 'Small: 512 MB', description: 'To try it out, or for one small server' },
  { value: '1024', label: 'Standard: 1 GB', description: 'A good start for most bots' },
  { value: '2048', label: 'Large: 2 GB', description: 'For many players at the same time' },
];

const steps = ['Where and how big', 'Who can connect', 'Check and create'];

interface PartProps {
  readonly form: Form;
  readonly hosts: readonly Host[];
  readonly onChange: (change: Partial<Form>) => void;
  readonly errorOf: ErrorOf;
}

function Basics({ form, hosts, onChange, errorOf }: PartProps) {
  return (
    <>
      <TextField
        label="Name"
        hint="For example “Music 1”"
        autoComplete="off"
        value={form.name}
        onChange={(event) => {
          onChange({ name: event.target.value });
        }}
        error={errorOf('name')}
      />
      <SelectField
        label="Host"
        value={form.hostId}
        onValueChange={(hostId) => {
          // Another host has other addresses and networks.
          const bindings = form.draft.bindings.map((item) => ({ ...item, address: '127.0.0.1' }));
          const draft = { ...form.draft, bindings, networkId: null };
          onChange({ hostId, draft, confirmExposure: false });
        }}
        options={hostOptions(hosts)}
        error={errorOf('hostId')}
      />
    </>
  );
}

function WhoConnects({ form, onChange }: PartProps) {
  const can = useCan();
  const options = useAddressOptions(form.hostId, can('hosts.read', form.hostId));
  const mayOpen = can('network.manage', form.hostId);
  const chosen = form.draft.bindings[0]?.address ?? '';
  const texts: Record<string, { label: string; description: string }> = {
    '127.0.0.1': {
      label: 'Only programs on this server',
      description: 'The safest choice. Right if your bot runs on the same server.',
    },
    '0.0.0.0': {
      label: 'Everybody, also from the internet',
      description: 'Anybody can try to connect. You have to confirm this at the end.',
    },
  };
  const choices = options
    .filter(({ value }) => value !== '::' && (mayOpen || value === '127.0.0.1'))
    .map(({ value, label }) => ({
      value,
      ...(texts[value] ?? {
        label,
        description: 'Only devices that can reach this address',
      }),
    }));
  return (
    <>
      <Choices
        label="Who should be able to connect?"
        value={chosen}
        onValueChange={(address) => {
          const binding = { address, port: '', containerPort: '', protocol: 'tcp' as const };
          onChange({ draft: { ...form.draft, bindings: [binding] }, confirmExposure: false });
        }}
        options={choices}
      />
      {!mayOpen && (
        <p className="text-muted">You may not open it to others. Ask an administrator for that.</p>
      )}
    </>
  );
}

const Steps = ({ current }: { readonly current: number }) => (
  <ol className="flex flex-wrap gap-x-6 gap-y-2" aria-label="Steps">
    {steps.map((name, index) => (
      <li
        key={name}
        aria-current={index === current ? 'step' : undefined}
        className={index === current ? 'font-medium text-accent' : 'text-muted'}
      >
        {index + 1}. {name}
      </li>
    ))}
  </ol>
);

function CreateInstance({ hosts }: { readonly hosts: readonly Host[] }) {
  const can = useCan();
  const router = useRouter();
  const [isAdvanced, setAdvanced] = useState(false);
  const [step, setStep] = useState(0);
  const [tried, setTried] = useState(false);
  const [form, setForm] = useState<Form>(() => ({
    hostId: (hosts.find(({ state }) => state === 'online') ?? hosts[0])?.id ?? '',
    name: '',
    description: '',
    groupId: null,
    tags: '',
    password: '',
    proxyPassword: '',
    start: true,
    confirmExposure: false,
    draft: toDraft({
      software: softwareSchema.parse({}),
      settings: defaultSettings,
      bindings: defaultBindings,
    }),
  }));
  const change = (next: Partial<Form>) => {
    setForm((before) => ({ ...before, ...next }));
  };
  const changeDraft = (next: Partial<Draft>) => {
    setForm((before) => ({ ...before, draft: { ...before.draft, ...next } }));
  };

  const mayStart = can('instances.operate', form.hostId);
  const parsed = createInstanceSchema.safeParse({
    ...toRequest(form),
    start: form.start && mayStart,
  });
  const errorOf = errorFinder(tried ? parsed.error?.issues : undefined);
  const settled = useSettled(form);
  const asked = checkInstanceSchema.safeParse({
    hostId: settled.hostId,
    ...fromDraft(settled.draft),
  });
  const check = useQuery(instanceCheckQuery(asked.success ? asked.data : null));
  // Never an answer about what was there before the last change.
  const isCurrent = settled === form && !check.isPlaceholderData && asked.success;
  const result = asked.success ? check.data : undefined;

  const create = useMutation({
    mutationFn: async () => {
      if (!parsed.success) return;
      const created = await api<Instance>('/instances', { method: 'POST', body: parsed.data });
      router.push(`/instances/${created.id}`);
    },
  });
  const submit = () => {
    setTried(true);
    if (parsed.success) create.mutate();
  };
  const next = () => {
    const isNamed = !parsed.error?.issues.some(({ path }) => path[0] === 'name');
    if (step === 0 && !isNamed) {
      setTried(true);
      return;
    }
    setTried(false);
    setStep(step + 1);
  };
  const blocked =
    !isCurrent ||
    !result ||
    result.problems.length > 0 ||
    (result.exposed && !form.confirmExposure);

  const part = { form, hosts, onChange: change, errorOf };
  const draft = { draft: form.draft, onChange: changeDraft, errorOf };
  const review = (
    <>
      {!asked.success && <p className="text-muted">Correct the marked fields first.</p>}
      {asked.success && check.isError && !result && (
        <Failure error={check.error} onRetry={() => void check.refetch()} />
      )}
      {asked.success && !check.isError && !result && <Loading rows={2} />}
      {result && <CheckResult check={result} />}
      {result?.exposed && (
        <ConfirmExposure
          checked={form.confirmExposure}
          onChange={(confirmExposure) => {
            change({ confirmExposure });
          }}
        />
      )}
      {mayStart && (
        <Checkbox
          label="Start it right away"
          checked={form.start}
          onCheckedChange={(start) => {
            change({ start });
          }}
        />
      )}
      <FormMessage>{create.isError && messageOf(create.error)}</FormMessage>
    </>
  );
  const createButton = (
    <Button
      variant="primary"
      disabled={asked.success && parsed.success && blocked}
      pending={create.isPending || create.isSuccess}
      onClick={submit}
    >
      Create instance
    </Button>
  );
  const section = (title: string, children: ReactNode, description?: string) => (
    <Section title={title} description={description}>
      <div className="grid gap-4">{children}</div>
    </Section>
  );

  return (
    <>
      <PageHeader
        title="Create instance"
        description={
          isAdvanced
            ? 'Every setting. You can change all of them later too.'
            : 'Three short steps. You can change everything later.'
        }
      >
        <Button
          onClick={() => {
            setAdvanced(!isAdvanced);
            setTried(false);
            setStep(0);
          }}
        >
          {isAdvanced ? 'Simple setup' : 'Advanced setup'}
        </Button>
      </PageHeader>
      {isAdvanced ? (
        <>
          {section(
            'Instance',
            <div className="grid items-start gap-x-6 gap-y-4 sm:grid-cols-2">
              <Basics {...part} />
              <TextField
                label="Description"
                value={form.description}
                onChange={(event) => {
                  change({ description: event.target.value });
                }}
                error={errorOf('description')}
              />
              <TextField
                label="Tags"
                hint="Separated by commas"
                value={form.tags}
                onChange={(event) => {
                  change({ tags: event.target.value });
                }}
                error={errorOf('tags')}
              />
              <GroupField
                value={form.groupId}
                onChange={(groupId) => {
                  change({ groupId });
                }}
              />
              <TextField
                label="Password"
                hint="Leave empty to get a strong random one"
                type="password"
                autoComplete="new-password"
                value={form.password}
                onChange={(event) => {
                  change({ password: event.target.value });
                }}
                error={errorOf('password')}
              />
            </div>,
          )}
          {section('Software', <SoftwarePart {...draft} />)}
          {section('Resources', <ResourcesPart {...draft} />)}
          {section('Network', <NetworkPart {...draft} hostId={form.hostId} />)}
          {section('Java and environment', <JavaPart {...draft} />)}
          {section('Storage', <StoragePart {...draft} />)}
          {section(
            'Proxy',
            <ProxyPart
              {...draft}
              hasPassword={false}
              password={form.proxyPassword}
              onPassword={(proxyPassword) => {
                change({ proxyPassword });
              }}
            />,
          )}
          {section(
            'Check and create',
            <>
              {review}
              <div className="flex justify-end">{createButton}</div>
            </>,
          )}
        </>
      ) : (
        <Section title={steps[step] ?? ''}>
          <div className="grid max-w-2xl gap-5">
            <Steps current={step} />
            {step === 0 && (
              <>
                <Basics {...part} />
                <Choices
                  label="Size"
                  value={form.draft.memoryMb}
                  onValueChange={(memoryMb) => {
                    changeDraft({ memoryMb });
                  }}
                  options={sizes}
                />
              </>
            )}
            {step === 1 && <WhoConnects {...part} />}
            {step === 2 && (
              <>
                <p>
                  <span className="font-medium">{form.name}</span> on{' '}
                  {hosts.find(({ id }) => id === form.hostId)?.name}, with {form.draft.memoryMb} MB
                  of memory. It gets a strong random password.
                </p>
                {review}
              </>
            )}
            <div className="flex justify-between gap-2">
              {step === 0 ? (
                <Button asChild>
                  <Link href="/instances">Cancel</Link>
                </Button>
              ) : (
                <Button
                  onClick={() => {
                    setStep(step - 1);
                  }}
                >
                  Back
                </Button>
              )}
              {step < 2 ? (
                <Button variant="primary" onClick={next}>
                  Continue
                </Button>
              ) : (
                createButton
              )}
            </div>
          </div>
        </Section>
      )}
    </>
  );
}

function WithHosts() {
  const can = useCan();
  const hosts = useQuery(queries.hosts);
  return (
    <Loaded query={hosts}>
      {(items) => {
        const allowed = items.filter(({ id }) => can('instances.manage', id));
        return allowed.length > 0 ? (
          <CreateInstance hosts={allowed} />
        ) : (
          <Empty icon={Server} title="No host to use">
            Add a Docker host first, or ask an administrator for access to one.
          </Empty>
        );
      }}
    </Loaded>
  );
}

export function NewInstancePage() {
  return (
    <Guard permission="instances.manage" host="any">
      <WithHosts />
    </Guard>
  );
}
