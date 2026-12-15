'use client';

import type { ReleaseDetails, ReleaseImage, releaseFileSchema } from '@lavalink-manager/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import type { z } from 'zod';

import { Guard } from '@/components/parts/guard';
import {
  architectureText,
  channelNames,
  PlatformStatus,
  ReleaseAge,
} from '@/components/parts/version-text';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { useConfirm } from '@/components/ui/dialog';
import { Facts, PageHeader, Section, Time } from '@/components/ui/display';
import { api } from '@/lib/api';
import { fileSize } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { queries, useCan, versionQuery } from '@/lib/queries';

const unknown = <span className="text-muted">Unavailable</span>;
const mono = (text: string) => <span className="font-mono text-xs break-all">{text}</span>;

const imageColumns: Column<ReleaseImage & { id: string }>[] = [
  { name: 'Variant', cell: ({ name }) => <span className="font-medium">{name}</span> },
  { name: 'Java', cell: ({ java }) => java ?? unknown },
  { name: 'Processors', cell: ({ architectures }) => architectureText(architectures) },
  { name: 'Image', cell: ({ reference }) => mono(reference) },
];

type File = z.infer<typeof releaseFileSchema> & { id: string };
const fileColumns: Column<File>[] = [
  { name: 'File', cell: ({ name }) => <span className="font-medium">{name}</span> },
  { name: 'Size', cell: ({ size }) => fileSize(size) },
  { name: 'From', cell: ({ source }) => (source === 'uploaded' ? 'Uploaded here' : 'The project') },
  {
    name: 'SHA-256',
    cell: ({ sha256 }) =>
      sha256 === null ? <span className="text-muted">Not published</span> : mono(sha256),
  },
];

const servers = { v4: 'Lavalink v4', v3: 'Lavalink v3, which is no longer developed' };

function Details({ release }: { readonly release: ReleaseDetails }) {
  const facts: [string, ReactNode][] = [
    ['State', <ReleaseAge key="age" release={release} />],
    ['Server build', release.distributionName],
    ['Channel', channelNames[release.channel]],
    ['Published', release.publishedAt === null ? unknown : <Time at={release.publishedAt} />],
    ['API', release.server ? servers[release.server] : 'Not known to this manager'],
    ['Needs Java', release.minimumJava === null ? unknown : `${release.minimumJava} or newer`],
  ];
  return (
    <>
      <Section title="About this version">
        <Facts items={facts} />
      </Section>
      <Section title="Voice platforms">
        <div className="grid gap-5">
          {release.compatibility.map((item) => (
            <div key={item.platformId} className="grid justify-items-start gap-1.5">
              <PlatformStatus item={item} />
              <p>{item.summary}</p>
              {item.notes.map((note) => (
                <p key={note} className="text-muted">
                  {note}
                </p>
              ))}
              {item.evidence.map(({ claim, url, checkedAt }) => (
                <p key={claim} className="text-muted">
                  {claim}{' '}
                  <a href={url} target="_blank" rel="noreferrer" className="underline">
                    Source
                  </a>
                  , read on {checkedAt}.
                </p>
              ))}
            </div>
          ))}
        </div>
      </Section>
    </>
  );
}

function Version({ id }: { readonly id: string }) {
  const can = useCan();
  const router = useRouter();
  const confirm = useConfirm();
  const client = useQueryClient();
  const version = useQuery(versionQuery(id));
  const distributions = useQuery(queries.distributions);
  const check = useAction(async () => {
    client.setQueryData(
      versionQuery(id).queryKey,
      await api<ReleaseDetails>(`/versions/${id}/check`, { method: 'POST' }),
    );
  });
  const remove = useAction(async () => {
    await api(`/versions/${id}`, { method: 'DELETE' });
    router.push('/versions');
  }, 'Version deleted');

  return (
    <Loaded query={version} rows={8}>
      {(release) => {
        const distribution = distributions.data?.find((item) => item.id === release.distributionId);
        const name = `${release.distributionName} ${release.version}`;
        const uploaded = release.files.some(({ source }) => source === 'uploaded');
        return (
          <>
            <PageHeader title={name}>
              {release.url !== null && (
                <Button asChild>
                  <a href={release.url} target="_blank" rel="noreferrer">
                    <ExternalLink aria-hidden />
                    Open on GitHub
                  </a>
                </Button>
              )}
              {uploaded && can('distributions.manage') && (
                <Button
                  pending={remove.isPending}
                  onClick={async () => {
                    const sure = await confirm({
                      title: `Delete ${name}?`,
                      description: 'The uploaded file is deleted as well.',
                      action: 'Delete version',
                      danger: true,
                    });
                    if (sure) remove.mutate();
                  }}
                >
                  <Trash2 aria-hidden />
                  Delete
                </Button>
              )}
            </PageHeader>
            <Details release={release} />
            {distribution?.image != null && (
              <Section
                flush
                title="Container images"
                description={
                  release.imagesCheckedAt !== null && (
                    <>
                      Last checked <Time at={release.imagesCheckedAt} />
                    </>
                  )
                }
                action={
                  release.channel !== 'nightly' && (
                    <Button
                      pending={check.isPending}
                      onClick={() => {
                        check.mutate();
                      }}
                    >
                      <RefreshCw aria-hidden />
                      Check the registry
                    </Button>
                  )
                }
              >
                {release.images.length > 0 ? (
                  <Table
                    label="Container images"
                    columns={imageColumns}
                    rows={release.images.map((image) => ({ ...image, id: image.variant }))}
                  />
                ) : (
                  <Empty
                    icon={Box}
                    title={
                      release.imagesCheckedAt === null ? 'Not checked yet' : 'No images published'
                    }
                  >
                    {release.imagesCheckedAt === null &&
                      'Images of older versions are only looked up when you ask for them.'}
                  </Empty>
                )}
              </Section>
            )}
            {release.files.length > 0 && (
              <Section flush title="JAR files">
                <Table
                  label="JAR files"
                  columns={fileColumns}
                  rows={release.files.map((file) => ({ ...file, id: file.name }))}
                />
              </Section>
            )}
            {release.notes.trim() !== '' && (
              <Section title="Release notes" description="As written by the project.">
                <div className="max-w-prose break-words whitespace-pre-wrap">{release.notes}</div>
              </Section>
            )}
          </>
        );
      }}
    </Loaded>
  );
}

export function VersionPage({ id }: { readonly id: string }) {
  return (
    <Guard permission="updates.read" host="any">
      <Version id={id} />
    </Guard>
  );
}
