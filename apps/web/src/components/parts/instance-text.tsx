import {
  type ChangedPart,
  type Exposure,
  type Instance,
  type InstanceAction,
  socketText,
  type Software,
  type UsedBinding,
} from '@lavalink-manager/shared';

import { Badge, statusIcons, type Tone } from '@/components/ui/display';

import { channelNames } from './version-text';

const states: Record<
  Instance['state'],
  { readonly label: string; readonly tone: Tone; readonly icon: keyof typeof statusIcons }
> = {
  new: { label: 'Never started', tone: 'neutral', icon: 'waiting' },
  running: { label: 'Running', tone: 'good', icon: 'ok' },
  restarting: { label: 'Keeps restarting', tone: 'bad', icon: 'warning' },
  stopped: { label: 'Stopped', tone: 'neutral', icon: 'stopped' },
  failed: { label: 'Stopped by itself', tone: 'bad', icon: 'failed' },
  missing: { label: 'Container is gone', tone: 'bad', icon: 'failed' },
  unknown: { label: 'Host is offline', tone: 'warn', icon: 'warning' },
};

const activities: Record<string, string> = {
  'instance.start': 'Starting',
  'instance.stop': 'Stopping',
  'instance.kill': 'Stopping',
  'instance.restart': 'Restarting',
  'instance.apply': 'Applying changes',
  'instance.recreate': 'Making a new container',
  'instance.rebuild': 'Updating the container',
  'instance.delete': 'Deleting',
};

export function InstanceState({ instance }: { readonly instance: Instance }) {
  const { activity, maintenance, state } = instance;
  const { label, tone, icon } = states[state];
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {activity ? (
        <Badge tone="active" icon={statusIcons.working} spin>
          {activities[activity.type] ?? 'Working'}
        </Badge>
      ) : (
        <Badge tone={tone} icon={statusIcons[icon]}>
          {label}
        </Badge>
      )}
      {maintenance !== null && (
        <Badge tone="warn" icon={statusIcons.warning}>
          Maintenance
        </Badge>
      )}
    </span>
  );
}

export const changedText: Record<ChangedPart, string> = {
  version: 'version',
  resources: 'resources',
  java: 'Java options and variables',
  network: 'network',
  storage: 'storage',
  passwords: 'passwords',
};

const exposureStyles: Record<
  Exposure,
  { readonly label: string; readonly tone: Tone; readonly icon: keyof typeof statusIcons }
> = {
  local: { label: 'This server only', tone: 'good', icon: 'ok' },
  private: { label: 'Private network', tone: 'active', icon: 'ok' },
  public: { label: 'Public', tone: 'warn', icon: 'warning' },
  all: { label: 'All addresses', tone: 'warn', icon: 'warning' },
};
export function ExposureBadge({ exposure }: { readonly exposure: Exposure }) {
  const { label, tone, icon } = exposureStyles[exposure];
  return (
    <Badge tone={tone} icon={statusIcons[icon]}>
      {label}
    </Badge>
  );
}

export const bindingText = ({ address, port, protocol }: UsedBinding): string =>
  `${socketText(address, port)}${protocol === 'udp' ? '/udp' : ''}`;

export const versionText = ({ version }: Software): string =>
  version.mode === 'pinned'
    ? `Always ${version.version}`
    : `Newest in “${channelNames[version.channel]}”`;

export const actionLabels: Record<InstanceAction, string> = {
  start: 'Start',
  stop: 'Stop',
  kill: 'Force stop',
  restart: 'Restart',
  apply: 'Apply changes',
  recreate: 'Make a new container',
  rebuild: 'Get the newest version',
};
