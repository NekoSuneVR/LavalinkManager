import type { Job } from '@lavalink-manager/shared';

import { Badge, statusIcons, type Tone } from '@/components/ui/display';

const titles: Record<string, string> = { 'system.prune': 'Delete old records' };
export const jobTitle = (type: string): string => titles[type] ?? type;

const states: Record<Job['state'], { label: string; tone: Tone; icon: keyof typeof statusIcons }> =
  {
    queued: { label: 'Waiting', tone: 'neutral', icon: 'waiting' },
    running: { label: 'Running', tone: 'active', icon: 'working' },
    succeeded: { label: 'Done', tone: 'good', icon: 'ok' },
    failed: { label: 'Failed', tone: 'bad', icon: 'failed' },
    cancelled: { label: 'Cancelled', tone: 'neutral', icon: 'stopped' },
  };
export const jobStateOptions = Object.entries(states).map(([value, { label }]) => ({
  value,
  label,
}));

export function JobState({ job }: { readonly job: Job }) {
  const { label, tone, icon } = states[job.state];
  return (
    <Badge tone={tone} icon={statusIcons[icon]} spin={job.state === 'running'}>
      {label}
      {job.state === 'running' && ` ${job.progress}%`}
    </Badge>
  );
}
