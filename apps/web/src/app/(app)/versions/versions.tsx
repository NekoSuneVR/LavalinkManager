'use client';

import {
  type Distribution,
  type Platform,
  type Release,
  releaseChannels,
  softwareSchema,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Tags } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { Guard } from '@/components/parts/guard';
import {
  architectureText,
  channelNames,
  javaText,
  PlatformStatus,
  ReleaseAge,
} from '@/components/parts/version-text';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import {
  Badge,
  CopyButton,
  Facts,
  PageHeader,
  Section,
  statusIcons,
  Time,
} from '@/components/ui/display';
import { Checkbox, Select, SelectField } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { fullTime } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { useLive } from '@/lib/live';
import { queries, resolveQuery, useCan } from '@/lib/queries';

const unknown = <span className="text-muted">Unavailable</span>;
const channelOptions = releaseChannels.map((value) => ({ value, label: channelNames[value] }));

/** Tells what the settings of an instance lead to, before there is an instance. */
function Chooser({
  distributions,
  platforms,
}: {
  readonly distributions: readonly Distribution[];
  readonly platforms: readonly Platform[];
}) {
  const [distributionId, setDistributionId] = useState('official');
  const [channel, setChannel] = useState<Release['channel']>('stable');
  const [variant, setVariant] = useState<string | null>(null);
  const [platformIds, setPlatformIds] = useState<string[]>(['discord']);
  const distribution = distributions.find((item) => item.id === distributionId);
  const variants = distribution?.variants ?? [];

  const software = softwareSchema.parse({
    distributionId,
    // The API wants at least one, and the last one cannot be switched off.
    platformIds,
    variant,
    version: { mode: 'channel', channel },
  });
  const answer = useQuery(resolveQuery(software));

  return (
    <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[18rem_1fr]">
      <div className="grid content-start gap-4">
        {distributions.length > 1 && (
          <SelectField
            label="Server build"
            value={distributionId}
            onValueChange={(value) => {
              setDistributionId(value);
              setVariant(null);
            }}
            options={distributions.map(({ id, name }) => ({ value: id, label: name }))}
          />
        )}
        <SelectField
          label="Channel"
          value={channel}
          onValueChange={(value) => {
            setChannel(value as Release['channel']);
          }}
          options={channelOptions}
        />
        {variants.length > 1 && (
          <SelectField
            label="Image variant"
            value={variant ?? variants[0]?.id ?? ''}
            onValueChange={setVariant}
            options={variants.map(({ id, name }) => ({ value: id, label: name }))}
          />
        )}
        {platforms.length > 1 && (
          <fieldset className="grid gap-2">
            <legend className="mb-1.5 font-medium">Voice platforms</legend>
            {platforms.map(({ id, name }) => {
              const checked = platformIds.includes(id);
              return (
                <Checkbox
                  key={id}
                  label={name}
                  checked={checked}
                  disabled={checked && platformIds.length === 1}
                  onCheckedChange={(next) => {
                    setPlatformIds(
                      next ? [...platformIds, id] : platformIds.filter((item) => item !== id),
                    );
                  }}
                />
              );
            })}
          </fieldset>
        )}
      </div>
      <div aria-live="polite" className="min-w-0">
        <Loaded query={answer} rows={4}>
          {({ release, image, compatibility, problems, warnings }) => (
            <div className="grid gap-4">
              {release && (
                <p className="text-lg font-semibold">
                  {release.distributionName} {release.version}
                </p>
              )}
              {compatibility.map((item) => (
                <div key={item.platformId} className="grid justify-items-start gap-1.5">
                  <PlatformStatus item={item} />
                  <p>{item.summary}</p>
                  {item.notes.map((note) => (
                    <p key={note} className="text-muted">
                      {note}
                    </p>
                  ))}
                </div>
              ))}
              {[
                ...problems.map((text) => ({ text, problem: true })),
                ...warnings.map((text) => ({ text, problem: false })),
              ].map(({ text, problem }) => (
                <p key={text} className="flex items-start gap-2">
                  <Badge
                    tone={problem ? 'bad' : 'warn'}
                    icon={statusIcons[problem ? 'failed' : 'warning']}
                  >
                    {problem ? 'Problem' : 'Note'}
                  </Badge>
                  <span className="pt-0.5">{text}</span>
                </p>
              ))}
              {image && (
                <>
                  <Facts
                    items={[
                      [
                        'Image',
                        <span key="image" className="font-mono text-xs break-all">
                          {image.reference}
                        </span>,
                      ],
                      ['Java', image.java ?? unknown],
                      ['Processors', architectureText(image.architectures)],
                    ]}
                  />
                  <div>
                    <CopyButton value={image.reference} label="Copy image name" />
                  </div>
                </>
              )}
            </div>
          )}
        </Loaded>
      </div>
    </div>
  );
}

const columns: Column<Release>[] = [
  {
    name: 'Version',
    cell: (release) => (
      <div>
        <Link href={`/versions/${release.id}`} className="font-medium hover:underline">
          {release.version}
        </Link>
        <p className="text-muted">
          {release.distributionName}, {channelNames[release.channel].toLowerCase()}
        </p>
      </div>
    ),
  },
  { name: 'State', cell: (release) => <ReleaseAge release={release} /> },
  {
    name: 'Voice',
    cell: (release) => (
      <div className="flex flex-wrap gap-1.5">
        {release.compatibility.map((item) => (
          <PlatformStatus key={item.platformId} item={item} />
        ))}
      </div>
    ),
  },
  { name: 'Java', cell: (release) => javaText(release) ?? '–' },
  {
    name: 'Processors',
    cell: ({ images }) =>
      images.length === 0
        ? '–'
        : architectureText([...new Set(images.flatMap((image) => image.architectures))]),
  },
  {
    name: 'Published',
    cell: ({ publishedAt }) => (publishedAt === null ? '–' : <Time at={publishedAt} />),
  },
];

/** Says when the list may be out of date, and why. */
function CheckStates({ distributions }: { readonly distributions: readonly Distribution[] }) {
  const troubled = distributions.filter(
    ({ check }) => check?.state === 'failed' || check?.state === 'limited',
  );
  return troubled.map(({ id, name, check }) => (
    <p key={id} className="flex items-start gap-2 border-b px-5 py-3">
      <Badge tone="warn" icon={statusIcons.warning}>
        {name}
      </Badge>
      <span className="min-w-0 pt-0.5 break-words">
        {check?.error}
        {check?.retryAt != null && `. Next try after ${fullTime(check.retryAt)}`}
        {check?.succeededAt == null
          ? '. It was never checked completely.'
          : '. Older data is shown.'}
      </span>
    </p>
  ));
}

const all = { value: 'all', label: 'All builds' };
const allChannels = { value: 'all', label: 'All channels' };

function List({ distributions }: { readonly distributions: readonly Distribution[] }) {
  const versions = useQuery(queries.versions);
  const [build, setBuild] = useState('all');
  const [channel, setChannel] = useState('all');
  const [old, setOld] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
        {distributions.length > 1 && (
          <Select
            aria-label="Server build"
            className="w-48"
            value={build}
            onValueChange={setBuild}
            options={[all, ...distributions.map(({ id, name }) => ({ value: id, label: name }))]}
          />
        )}
        <Select
          aria-label="Filter by channel"
          className="w-48"
          value={channel}
          onValueChange={setChannel}
          options={[allChannels, ...channelOptions]}
        />
        <Checkbox label="Show old generations" checked={old} onCheckedChange={setOld} />
      </div>
      <CheckStates distributions={distributions} />
      <Loaded query={versions} rows={8}>
        {(rows) => {
          const shown = rows.filter(
            (row) =>
              (build === 'all' || row.distributionId === build) &&
              (channel === 'all' || row.channel === channel) &&
              (old || row.age !== 'legacy'),
          );
          if (shown.length > 0) return <Table label="Versions" columns={columns} rows={shown} />;
          return (
            <Empty icon={Tags} title={rows.length === 0 ? 'No versions yet' : 'Nothing found'}>
              {rows.length === 0
                ? 'They appear after the first check, which needs access to the internet.'
                : 'Choose another channel or build.'}
            </Empty>
          );
        }}
      </Loaded>
    </>
  );
}

function Versions() {
  const can = useCan();
  useLive(...(can('jobs.read') ? (['jobs'] as const) : []));
  const distributions = useQuery(queries.distributions);
  const platforms = useQuery(queries.platforms);
  const check = useAction(
    () => api('/jobs', { method: 'POST', body: { type: 'versions.refresh' } }),
    'Looking for new versions',
  );
  const checked = distributions.data?.flatMap((item) => item.check?.succeededAt ?? []) ?? [];

  return (
    <>
      <PageHeader
        title="Versions"
        description="Lavalink releases with their images, and whether voice works with them."
      >
        {can('jobs.manage') && (
          <Button
            pending={check.isPending}
            onClick={() => {
              check.mutate();
            }}
          >
            <RefreshCw aria-hidden />
            Check now
          </Button>
        )}
      </PageHeader>
      <Section
        title="What a new instance would run"
        description="The newest version for these settings. Nothing is installed here."
      >
        <Loaded query={distributions}>
          {(builds) => (
            <Loaded query={platforms}>
              {(items) => <Chooser distributions={builds} platforms={items} />}
            </Loaded>
          )}
        </Loaded>
      </Section>
      <Section
        flush
        title="All versions"
        description={
          checked.length > 0 && (
            <>
              Last checked <Time at={Math.max(...checked)} />
            </>
          )
        }
      >
        <Loaded query={distributions}>{(builds) => <List distributions={builds} />}</Loaded>
      </Section>
    </>
  );
}

export function VersionsPage() {
  return (
    <Guard permission="updates.read" host="any">
      <Versions />
    </Guard>
  );
}
