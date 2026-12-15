'use client';

import type { Job } from '@lavalink-manager/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Brush, ListChecks } from 'lucide-react';
import { useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { JobState, jobStateOptions, jobTitle } from '@/components/parts/job-text';
import { Button } from '@/components/ui/button';
import { type Column, Empty, PagedTable } from '@/components/ui/data';
import { Badge, PageHeader, Section, statusIcons, Time } from '@/components/ui/display';
import { Select } from '@/components/ui/fields';
import { api } from '@/lib/api';
import { duration } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { type LiveState, useLiveJobs } from '@/lib/live';
import { jobsQuery, useCan } from '@/lib/queries';

function LiveBadge({ state }: { readonly state: LiveState }) {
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

function JobAction({ job }: { readonly job: Job }) {
  const active = job.state === 'queued' || job.state === 'running';
  const action = useAction(
    () => api(`/jobs/${job.id}/${active ? 'cancel' : 'retry'}`, { method: 'POST' }),
    active ? 'Job cancelled' : 'Job queued again',
  );
  if (job.state === 'succeeded') return null;
  return (
    <Button
      variant="ghost"
      pending={action.isPending}
      onClick={() => {
        action.mutate();
      }}
    >
      {active ? 'Cancel' : 'Retry'}
    </Button>
  );
}

function JobList() {
  const can = useCan();
  const live = useLiveJobs();
  const [state, setState] = useState('all');
  const query = useInfiniteQuery(jobsQuery(state === 'all' ? {} : { state }));
  const prune = useAction(
    () => api('/jobs', { method: 'POST', body: { type: 'system.prune' } }),
    'Job started',
  );

  const columns: Column<Job>[] = [
    {
      name: 'Job',
      cell: (job) => (
        <div className="min-w-0">
          <p className="font-medium">{jobTitle(job.type)}</p>
          {(job.error ?? job.message) && (
            <p className={job.error ? 'text-bad' : 'text-muted'}>{job.error ?? job.message}</p>
          )}
        </div>
      ),
    },
    { name: 'State', cell: (job) => <JobState job={job} /> },
    { name: 'Created', cell: (job) => <Time at={job.createdAt} /> },
    {
      name: 'Took',
      cell: (job) =>
        job.startedAt && job.finishedAt ? duration(job.finishedAt - job.startedAt) : '–',
    },
    { name: 'Attempts', cell: (job) => `${job.attempts} of ${job.maxAttempts}` },
    ...(can('jobs.manage')
      ? [
          {
            name: 'Actions',
            quiet: true,
            className: 'md:text-right',
            cell: (job: Job) => <JobAction job={job} />,
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Jobs"
        description="Work that runs in the background. Jobs continue after a restart."
      >
        {can('jobs.manage') && (
          <Button
            pending={prune.isPending}
            onClick={() => {
              prune.mutate();
            }}
          >
            <Brush aria-hidden />
            Delete old records now
          </Button>
        )}
      </PageHeader>
      <Section
        flush
        title="History"
        action={
          <div className="flex items-center gap-3">
            <LiveBadge state={live} />
            <Select
              aria-label="State"
              className="w-36"
              value={state}
              onValueChange={setState}
              options={[{ value: 'all', label: 'All states' }, ...jobStateOptions]}
            />
          </div>
        }
      >
        <PagedTable
          label="Jobs"
          query={query}
          columns={columns}
          empty={
            <Empty icon={ListChecks} title={state === 'all' ? 'No jobs yet' : 'No jobs like this'}>
              {state === 'all' && 'Old records are deleted every night at 03:30, server time.'}
            </Empty>
          }
        />
      </Section>
    </>
  );
}

export function Jobs() {
  return (
    <Guard permission="jobs.read">
      <JobList />
    </Guard>
  );
}
