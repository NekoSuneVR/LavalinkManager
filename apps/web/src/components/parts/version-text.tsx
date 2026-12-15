import type { Compatibility, Release } from '@lavalink-manager/shared';

import { Badge, statusIcons, type Tone } from '@/components/ui/display';

interface Style {
  readonly label: string;
  readonly tone: Tone;
  readonly icon: keyof typeof statusIcons;
}

export const channelNames: Record<Release['channel'], string> = {
  stable: 'Stable',
  prerelease: 'Release candidate',
  beta: 'Beta',
  nightly: 'Nightly',
};

const ages: Record<Release['age'], Style> = {
  current: { label: 'Newest', tone: 'good', icon: 'ok' },
  outdated: { label: 'Outdated', tone: 'neutral', icon: 'waiting' },
  legacy: { label: 'Old generation', tone: 'warn', icon: 'warning' },
  unknown: { label: 'Unknown', tone: 'neutral', icon: 'waiting' },
};

export function ReleaseAge({ release }: { readonly release: Release }) {
  const { label, tone, icon }: Style = release.withdrawn
    ? { label: 'Withdrawn', tone: 'bad', icon: 'stopped' }
    : ages[release.age];
  return (
    <Badge tone={tone} icon={statusIcons[icon]}>
      {label}
    </Badge>
  );
}

const statuses: Record<Compatibility['status'], Omit<Style, 'label'> & { readonly text: string }> =
  {
    compatible: { text: 'works', tone: 'good', icon: 'ok' },
    'update-available': { text: 'update available', tone: 'active', icon: 'waiting' },
    warning: { text: 'may have problems', tone: 'warn', icon: 'warning' },
    unsupported: { text: 'does not work', tone: 'bad', icon: 'failed' },
    'breaking-change': { text: 'breaking change', tone: 'bad', icon: 'warning' },
    unverified: { text: 'unverified', tone: 'neutral', icon: 'waiting' },
    'waiting-for-upstream': { text: 'waiting for a fix', tone: 'warn', icon: 'waiting' },
  };

export function PlatformStatus({
  item,
}: {
  readonly item: Pick<Compatibility, 'platformName' | 'status'>;
}) {
  const { text, tone, icon } = statuses[item.status];
  return (
    <Badge tone={tone} icon={statusIcons[icon]}>
      {item.platformName}: {text}
    </Badge>
  );
}

/** Docker names of processors, as people know them. */
const processors: Record<string, string> = {
  amd64: 'x86-64',
  arm64: 'ARM64',
  'arm/v7': 'ARMv7',
  'arm/v6': 'ARMv6',
  386: 'x86 (32-bit)',
};
export const architectureText = (names: readonly string[]): string =>
  names.map((name) => processors[name] ?? name).join(', ');

/** For example "17", or "17 to 25" if the image variants differ. */
export function javaText(release: Release): string | null {
  const found = release.images.flatMap(({ java }) => java ?? []);
  if (found.length === 0) return null;
  const [low, high] = [Math.min(...found), Math.max(...found)];
  return low === high ? String(low) : `${low} to ${high}`;
}
