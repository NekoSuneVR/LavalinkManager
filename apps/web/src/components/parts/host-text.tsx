import type { Host, HostReport } from '@lavalink-manager/shared';

import { Badge, statusIcons, type Tone } from '@/components/ui/display';

const states: Record<Host['state'], { label: string; tone: Tone; icon: keyof typeof statusIcons }> =
  {
    waiting: { label: 'Waiting for agent', tone: 'neutral', icon: 'waiting' },
    online: { label: 'Online', tone: 'good', icon: 'ok' },
    offline: { label: 'Offline', tone: 'bad', icon: 'failed' },
    revoked: { label: 'Shut out', tone: 'warn', icon: 'stopped' },
  };

export function HostState({ state }: { readonly state: Host['state'] }) {
  const { label, tone, icon } = states[state];
  return (
    <Badge tone={tone} icon={statusIcons[icon]}>
      {label}
    </Badge>
  );
}

export function dockerText(report: HostReport | null): string {
  if (!report) return 'Unknown';
  const { docker } = report;
  if (docker.state === 'ready') return `Docker ${docker.version}`;
  return docker.state === 'unsupported' ? 'Not supported' : 'Not available';
}
