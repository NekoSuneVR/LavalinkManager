'use client';

import {
  type Distribution,
  type Host,
  type InstanceCheck,
  type Platform,
  type Release,
  releaseChannels,
  type Software,
  softwareSchema,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Loaded } from '@/components/ui/data';
import { Badge, statusIcons } from '@/components/ui/display';
import { Checkbox, Select, SelectField, TextArea, TextField } from '@/components/ui/fields';
import type { Draft, DraftBinding, ErrorOf } from '@/lib/instance-draft';
import { hostNetworkQuery, managedNetworksQuery, queries } from '@/lib/queries';

import { bindingText, ExposureBadge } from './instance-text';
import { channelNames } from './version-text';

export interface PartProps {
  readonly draft: Draft;
  readonly onChange: (change: Partial<Draft>) => void;
  readonly errorOf: ErrorOf;
}

const Columns = ({ children }: { readonly children: ReactNode }) => (
  <div className="grid items-start gap-x-6 gap-y-4 sm:grid-cols-2">{children}</div>
);

// Software -----------------------------------------------------------------------------------------

const channelOptions = releaseChannels.map((value) => ({
  value: `channel ${value}`,
  label: `Newest: ${channelNames[value]}`,
}));

function SoftwareFields({
  software,
  onChange,
  distributions,
  platforms,
  versions,
}: {
  readonly software: Software;
  readonly onChange: (software: Software) => void;
  readonly distributions: readonly Distribution[];
  readonly platforms: readonly Platform[];
  readonly versions: readonly Release[];
}) {
  const { distributionId, platformIds, variant, version } = software;
  const variants = distributions.find(({ id }) => id === distributionId)?.variants ?? [];
  const change = (next: Partial<Software>) => {
    onChange(softwareSchema.parse({ ...software, ...next }));
  };
  const pinned = version.mode === 'pinned' ? version.version : null;
  const own = versions.filter(
    (item) =>
      item.distributionId === distributionId && (item.version === pinned || !item.withdrawn),
  );
  const options = [
    ...channelOptions,
    ...own.map((item) => ({ value: `pinned ${item.version}`, label: `Always ${item.version}` })),
    // It may not be known any more, and must not silently become another one.
    ...(pinned !== null && !own.some((item) => item.version === pinned)
      ? [{ value: `pinned ${pinned}`, label: `Always ${pinned}` }]
      : []),
  ];
  return (
    <Columns>
      {distributions.length > 1 && (
        <SelectField
          label="Server build"
          value={distributionId}
          onValueChange={(id) => {
            change({
              distributionId: id,
              variant: null,
              version: { mode: 'channel', channel: 'stable' },
            });
          }}
          options={distributions.map(({ id, name }) => ({ value: id, label: name }))}
        />
      )}
      <SelectField
        label="Version"
        hint="With “Newest”, a later version is used when you choose “Get the newest version”."
        value={version.mode === 'channel' ? `channel ${version.channel}` : `pinned ${pinned ?? ''}`}
        onValueChange={(value) => {
          const [mode = '', ...rest] = value.split(' ');
          const name = rest.join(' ');
          change({
            version:
              mode === 'channel'
                ? { mode, channel: name as Release['channel'] }
                : { mode: 'pinned', version: name, digest: null },
          });
        }}
        options={options}
      />
      {variants.length > 1 && (
        <SelectField
          label="Image variant"
          value={variant ?? variants[0]?.id ?? ''}
          onValueChange={(value) => {
            change({ variant: value });
          }}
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
                  change({
                    platformIds: next
                      ? [...platformIds, id]
                      : platformIds.filter((item) => item !== id),
                  });
                }}
              />
            );
          })}
        </fieldset>
      )}
    </Columns>
  );
}

export function SoftwarePart({ draft, onChange }: PartProps) {
  const distributions = useQuery(queries.distributions);
  const platforms = useQuery(queries.platforms);
  const versions = useQuery(queries.versions);
  return (
    <Loaded query={distributions} rows={2}>
      {(builds) => (
        <Loaded query={platforms} rows={2}>
          {(items) => (
            <Loaded query={versions} rows={2}>
              {(releases) => (
                <SoftwareFields
                  software={draft.software}
                  onChange={(software) => {
                    onChange({ software });
                  }}
                  distributions={builds}
                  platforms={items}
                  versions={releases}
                />
              )}
            </Loaded>
          )}
        </Loaded>
      )}
    </Loaded>
  );
}

// Resources ----------------------------------------------------------------------------------------

export function ResourcesPart({ draft, onChange, errorOf }: PartProps) {
  return (
    <Columns>
      <TextField
        label="Memory, in MB"
        inputMode="numeric"
        value={draft.memoryMb}
        onChange={(event) => {
          onChange({ memoryMb: event.target.value });
        }}
        error={errorOf('settings.memoryMb')}
      />
      <TextField
        label="Java memory, in MB"
        hint="Leave empty to use 60% of the memory. Audio needs the rest."
        inputMode="numeric"
        value={draft.heapMb}
        onChange={(event) => {
          onChange({ heapMb: event.target.value });
        }}
        error={errorOf('settings.heapMb')}
      />
      <TextField
        label="Processor threads"
        hint="Can be a part of one, such as 0.5"
        inputMode="decimal"
        value={draft.cpus}
        onChange={(event) => {
          onChange({ cpus: event.target.value });
        }}
        error={errorOf('settings.cpus')}
      />
      <TextField
        label="Highest number of processes and threads"
        inputMode="numeric"
        value={draft.maxProcesses}
        onChange={(event) => {
          onChange({ maxProcesses: event.target.value });
        }}
        error={errorOf('settings.maxProcesses')}
      />
      <SelectField
        label="When it stops by itself"
        value={draft.restart}
        onValueChange={(value) => {
          onChange({ restart: value as Draft['restart'] });
        }}
        options={[
          { value: 'unless-stopped', label: 'Start it again' },
          { value: 'on-failure', label: 'Start it again after an error' },
          { value: 'no', label: 'Leave it stopped' },
        ]}
      />
      <TextField
        label="Time to stop, in seconds"
        hint="After that, Docker ends it by force."
        inputMode="numeric"
        value={draft.stopTimeoutSeconds}
        onChange={(event) => {
          onChange({ stopTimeoutSeconds: event.target.value });
        }}
        error={errorOf('settings.stopTimeoutSeconds')}
      />
    </Columns>
  );
}

// Java and storage ---------------------------------------------------------------------------------

export function JavaPart({ draft, onChange, errorOf }: PartProps) {
  return (
    <Columns>
      <TextArea
        label="Java options"
        hint="One per line"
        placeholder="-XX:+UseZGC"
        value={draft.jvmOptions}
        onChange={(event) => {
          onChange({ jvmOptions: event.target.value });
        }}
        error={errorOf('settings.jvmOptions')}
      />
      <TextArea
        label="Environment variables"
        hint="One NAME=value per line. Not for passwords: everybody who may see this instance can read them."
        placeholder="TZ=Europe/Berlin"
        value={draft.env}
        onChange={(event) => {
          onChange({ env: event.target.value });
        }}
        error={errorOf('settings.env')}
      />
    </Columns>
  );
}

export function StoragePart({ draft, onChange, errorOf }: PartProps) {
  return (
    <TextArea
      label="Folders to keep"
      hint="One per line. What Lavalink writes there survives when the container is replaced. A folder that you remove here keeps its data on the host."
      placeholder="/opt/Lavalink/plugins"
      value={draft.storage}
      onChange={(event) => {
        onChange({ storage: event.target.value });
      }}
      error={errorOf('settings.storage')}
    />
  );
}

export function ProxyPart({
  draft,
  onChange,
  errorOf,
  password,
  onPassword,
  hasPassword,
}: PartProps & {
  readonly password: string;
  readonly onPassword: (password: string) => void;
  readonly hasPassword: boolean;
}) {
  return (
    <div className="grid gap-4">
      <Checkbox
        label="Load tracks through an HTTP proxy"
        description="For servers that cannot reach the internet directly. Voice connections do not use it."
        checked={draft.useProxy}
        onCheckedChange={(useProxy) => {
          onChange({ useProxy });
        }}
      />
      {draft.useProxy && (
        <Columns>
          <TextField
            label="Proxy address"
            placeholder="proxy.example.com"
            value={draft.proxyHost}
            onChange={(event) => {
              onChange({ proxyHost: event.target.value });
            }}
            error={errorOf('settings.proxy.host')}
          />
          <TextField
            label="Proxy port"
            inputMode="numeric"
            value={draft.proxyPort}
            onChange={(event) => {
              onChange({ proxyPort: event.target.value });
            }}
            error={errorOf('settings.proxy.port')}
          />
          <TextField
            label="Proxy user"
            hint="Leave empty if it needs none"
            autoComplete="off"
            value={draft.proxyUser}
            onChange={(event) => {
              onChange({ proxyUser: event.target.value });
            }}
            error={errorOf('settings.proxy.user')}
          />
          <TextField
            label="Proxy password"
            hint={hasPassword ? 'Leave empty to keep the stored one' : undefined}
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => {
              onPassword(event.target.value);
            }}
          />
        </Columns>
      )}
    </div>
  );
}

// Network ------------------------------------------------------------------------------------------

interface AddressOption {
  readonly value: string;
  readonly label: string;
}

/** Addresses on which a port can be opened, with who can use each. */
export function useAddressOptions(hostId: string, enabled: boolean): AddressOption[] {
  const network = useQuery({ ...hostNetworkQuery(hostId), enabled: enabled && hostId !== '' });
  const own = (network.data?.addresses ?? []).filter(
    ({ kind }) => kind === 'private' || kind === 'tailscale' || kind === 'public',
  );
  const names = { private: 'private network', tailscale: 'Tailscale', public: 'the internet' };
  return [
    { value: '127.0.0.1', label: '127.0.0.1 (this server only)' },
    ...own.map(({ address, kind }) => ({
      value: address,
      label: `${address} (${names[kind as keyof typeof names]})`,
    })),
    { value: '0.0.0.0', label: '0.0.0.0 (all IPv4 addresses)' },
    { value: '::', label: ':: (all IPv6 addresses)' },
  ];
}

function Bindings({ draft, onChange, errorOf, hostId }: PartProps & { readonly hostId: string }) {
  const options = useAddressOptions(hostId, true);
  const isOnHost = draft.mode === 'host';
  const replace = (index: number, change: Partial<DraftBinding>) => {
    onChange({
      bindings: draft.bindings.map((item, at) => (at === index ? { ...item, ...change } : item)),
    });
  };
  return (
    <fieldset className="grid grid-cols-1 gap-3">
      <legend className="mb-1.5 font-medium">Ports on the host</legend>
      {draft.bindings.length === 0 && (
        <p className="text-muted">
          None. Only containers in the same Docker network can connect then.
        </p>
      )}
      {draft.bindings.map((binding, index) => {
        const known = options.some(({ value }) => value === binding.address);
        const number = index + 1;
        const error = errorOf(`bindings.${index}`);
        return (
          <div key={index} className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label={`Address ${number}`}
                className="w-64 max-w-full"
                value={binding.address}
                onValueChange={(address) => {
                  replace(index, { address });
                }}
                options={
                  known ? options : [...options, { value: binding.address, label: binding.address }]
                }
              />
              <input
                aria-label={`Port ${number}`}
                inputMode="numeric"
                placeholder="Automatic"
                className="h-9 w-28 rounded-lg border border-line-strong bg-surface px-3"
                value={binding.port}
                onChange={(event) => {
                  replace(index, { port: event.target.value });
                }}
              />
              {!isOnHost && (
                <>
                  <span className="text-muted">to</span>
                  <input
                    aria-label={`Port in the container ${number}`}
                    inputMode="numeric"
                    placeholder={draft.serverPort}
                    className="h-9 w-24 rounded-lg border border-line-strong bg-surface px-3"
                    value={binding.containerPort}
                    onChange={(event) => {
                      replace(index, { containerPort: event.target.value });
                    }}
                  />
                  <Select
                    aria-label={`Protocol ${number}`}
                    className="w-24"
                    value={binding.protocol}
                    onValueChange={(protocol) => {
                      replace(index, { protocol: protocol as DraftBinding['protocol'] });
                    }}
                    options={[
                      { value: 'tcp', label: 'TCP' },
                      { value: 'udp', label: 'UDP' },
                    ]}
                  />
                </>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove port ${number}`}
                onClick={() => {
                  onChange({ bindings: draft.bindings.filter((_, at) => at !== index) });
                }}
              >
                <X />
              </Button>
            </div>
            {error && <p className="text-[0.8125rem] text-bad">{error}</p>}
          </div>
        );
      })}
      {!(isOnHost && draft.bindings.length > 0) && (
        <div>
          <Button
            onClick={() => {
              onChange({
                bindings: [
                  ...draft.bindings,
                  { address: '127.0.0.1', port: '', containerPort: '', protocol: 'tcp' },
                ],
              });
            }}
          >
            <Plus aria-hidden />
            Add port
          </Button>
        </div>
      )}
    </fieldset>
  );
}

const modes = [
  { value: 'bridge', label: 'Standard Docker network' },
  { value: 'custom', label: 'A network of your own' },
  { value: 'host', label: 'Network of the host itself' },
];

export function NetworkPart(props: PartProps & { readonly hostId: string }) {
  const { draft, onChange, errorOf, hostId } = props;
  const networks = useQuery({ ...managedNetworksQuery(hostId), enabled: hostId !== '' });
  return (
    <div className="grid gap-6">
      <Columns>
        <SelectField
          label="Docker network"
          value={draft.mode}
          onValueChange={(mode) => {
            onChange({ mode: mode as Draft['mode'] });
          }}
          options={modes}
          hint={
            draft.mode === 'host'
              ? 'Less separation: Lavalink and its plugins can reach services that listen only on the host.'
              : undefined
          }
        />
        {draft.mode === 'custom' && (
          <SelectField
            label="Network"
            hint={
              networks.data?.length === 0 ? 'Create one on the page “Networks” first.' : undefined
            }
            error={errorOf('settings.network.networkId')}
            value={draft.networkId ?? ''}
            onValueChange={(networkId) => {
              onChange({ networkId });
            }}
            options={(networks.data ?? []).map(({ id, name, subnet }) => ({
              value: id,
              label: subnet ? `${name} (${subnet})` : name,
            }))}
          />
        )}
        {draft.mode === 'custom' && (
          <>
            <TextField
              label="Fixed IPv4 address"
              hint="Leave empty to let Docker choose"
              value={draft.ipv4}
              onChange={(event) => {
                onChange({ ipv4: event.target.value });
              }}
              error={errorOf('settings.network.ipv4')}
            />
            <TextField
              label="Fixed IPv6 address"
              value={draft.ipv6}
              onChange={(event) => {
                onChange({ ipv6: event.target.value });
              }}
              error={errorOf('settings.network.ipv6')}
            />
            <TextArea
              label="Other names"
              hint="One per line. Containers in this network can use them instead of an address."
              value={draft.aliases}
              onChange={(event) => {
                onChange({ aliases: event.target.value });
              }}
              error={errorOf('settings.network.aliases')}
            />
          </>
        )}
        {draft.mode !== 'host' && (
          <TextArea
            label="DNS servers"
            hint="One address per line. Leave empty to use those of the host."
            value={draft.dns}
            onChange={(event) => {
              onChange({ dns: event.target.value });
            }}
            error={errorOf('settings.network.dns')}
          />
        )}
      </Columns>
      <Bindings {...props} />
      <Columns>
        {draft.mode !== 'host' && (
          <TextField
            label="Port of Lavalink in the container"
            inputMode="numeric"
            value={draft.serverPort}
            onChange={(event) => {
              onChange({ serverPort: event.target.value });
            }}
            error={errorOf('settings.serverPort')}
          />
        )}
        <TextArea
          label="Docker labels"
          hint="One name=value per line, for example for a reverse proxy that reads them"
          value={draft.labels}
          onChange={(event) => {
            onChange({ labels: event.target.value });
          }}
          error={errorOf('settings.labels')}
        />
      </Columns>
    </div>
  );
}

// Result -------------------------------------------------------------------------------------------

export function CheckResult({ check }: { readonly check: InstanceCheck }) {
  const { problems, warnings, version, bindings } = check;
  const notes = [
    ...problems.map((text) => ({ text, isProblem: true })),
    ...warnings.map((text) => ({ text, isProblem: false })),
  ];
  return (
    <div className="grid gap-3" aria-live="polite">
      <p className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>
          Version: <span className="font-medium">{version ?? 'none found'}</span>
        </span>
        {bindings.map((binding) => (
          <span key={bindingText(binding)} className="flex items-center gap-2">
            <span className="font-mono">{bindingText(binding)}</span>
            <ExposureBadge exposure={binding.exposure} />
          </span>
        ))}
      </p>
      {notes.map(({ text, isProblem }) => (
        <p key={text} className="flex items-start gap-2">
          <Badge
            tone={isProblem ? 'bad' : 'warn'}
            icon={statusIcons[isProblem ? 'failed' : 'warning']}
          >
            {isProblem ? 'Problem' : 'Note'}
          </Badge>
          <span className="min-w-0 pt-0.5">{text}</span>
        </p>
      ))}
    </div>
  );
}

export function ConfirmExposure({
  checked,
  onChange,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <div className="rounded-lg bg-warn-soft px-4 py-3">
      <Checkbox
        label={
          <span className="font-medium">I want people on the internet to be able to connect</span>
        }
        description="Docker opens this port past the firewall of the server. Lavalink sends its password without encryption, so a private network or a reverse proxy with HTTPS is safer."
        checked={checked}
        onCheckedChange={onChange}
      />
    </div>
  );
}

export const hostOptions = (hosts: readonly Host[]) =>
  hosts.map(({ id, name, state }) => ({
    value: id,
    label: state === 'online' ? name : `${name} (not connected)`,
  }));
