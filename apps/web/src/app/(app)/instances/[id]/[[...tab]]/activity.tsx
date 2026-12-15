'use client';

import type { Instance, Job } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { ListChecks } from 'lucide-react';

import { JobState, jobTitle } from '@/components/parts/job-text';
import { Button } from '@/components/ui/button';
import { type Column, Empty, Loaded, Table } from '@/components/ui/data';
import { Section, Time } from '@/components/ui/display';
import { api } from '@/lib/api';
import { duration } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { instanceJobsQuery, useCan } from '@/lib/queries';

function CancelJob({ job }: { readonly job: Job }) {
  const cancel = useAction(
    () => api(`/jobs/${job.id}/cancel`, { method: 'POST' }),
    'Action cancelled',
  );
  if (job.state !== 'queued' && job.state !== 'running') return null;
  return (
    <Button
      variant="ghost"
      pending={cancel.isPending}
      onClick={() => {
        cancel.mutate();
      }}
    >
      Cancel
    </Button>
  );
}

const columns: Column<Job>[] = [
  {
    name: 'Action',
    cell: (job) => (
      <div className="min-w-0">
        <p className="font-medium">{jobTitle(job.type)}</p>
        {(job.error ?? job.message) && (
          <p className={job.error ? 'break-words text-bad' : 'text-muted'}>
            {job.error ?? job.message}
          </p>
        )}
      </div>
    ),
  },
  { name: 'State', cell: (job) => <JobState job={job} /> },
  { name: 'Started', cell: (job) => <Time at={job.createdAt} /> },
  {
    name: 'Took',
    cell: (job) =>
      job.startedAt && job.finishedAt ? duration(job.finishedAt - job.startedAt) : '–',
  },
];

export function ActivityTab({ instance }: { readonly instance: Instance }) {
  const can = useCan();
  const jobs = useQuery(instanceJobsQuery(instance.id));
  const allColumns: Column<Job>[] = can('jobs.manage')
    ? [
        ...columns,
        {
          name: 'Actions',
          quiet: true,
          className: 'md:text-right',
          cell: (job) => <CancelJob job={job} />,
        },
      ]
    : columns;
  return (
    <Section flush title="What was done lately">
      <Loaded query={jobs}>
        {(items) =>
          items.length === 0 ? (
            <Empty icon={ListChecks} title="Nothing yet">
              Starts, stops and changes appear here.
            </Empty>
          ) : (
            <Table label="Activity" columns={allColumns} rows={items} />
          )
        }
      </Loaded>
    </Section>
  );
}
