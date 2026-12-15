'use client';

import type { Enrolment } from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { DialogActions } from '@/components/ui/dialog';
import { Badge, CopyButton, statusIcons, Time } from '@/components/ui/display';
import { SelectField } from '@/components/ui/fields';
import { useLive } from '@/lib/live';
import { hostQuery } from '@/lib/queries';

const isLocal = (url: string) => /^https?:\/\/(localhost|127\.|\[::1\])/.test(url);

const environment = ({ managerUrl, token }: Enrolment): [string, string][] => [
  ['LM_MANAGER_URL', managerUrl],
  ['LM_ENROL_TOKEN', token],
  ...(managerUrl.startsWith('http:') && !isLocal(managerUrl)
    ? [['LM_ALLOW_HTTP', 'true'] as [string, string]]
    : []),
];

const dockerCommand = (enrolment: Enrolment) =>
  [
    'docker run -d --name lavalink-manager-agent',
    '--restart unless-stopped --network host',
    '--read-only --cap-drop ALL --security-opt no-new-privileges',
    '--memory 256m --pids-limit 100',
    '-v /var/run/docker.sock:/var/run/docker.sock',
    '-v lavalink-manager-agent:/data',
    ...environment(enrolment).map(([name, value]) => `-e ${name}=${value}`),
    enrolment.image,
  ].join(' \\\n  ');

const composeFile = (enrolment: Enrolment) => `services:
  agent:
    image: ${enrolment.image}
    container_name: lavalink-manager-agent
    restart: unless-stopped
    network_mode: host
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    mem_limit: 256m
    pids_limit: 100
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - data:/data
    environment:
${environment(enrolment)
  .map(([name, value]) => `      ${name}: '${value}'`)
  .join('\n')}

volumes:
  data:
    name: lavalink-manager-agent
`;

function Code({ label, children }: { readonly label: string; readonly children: string }) {
  return (
    <div className="grid grid-cols-1 gap-2">
      <pre
        role="region"
        aria-label={label}
        tabIndex={0}
        className="max-h-72 overflow-auto rounded-lg bg-raised p-3 font-mono text-xs"
      >
        {children}
      </pre>
      <div>
        <CopyButton value={children} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

/** How to connect a host, until its agent has arrived. The token is shown only here. */
export function InstallAgent({
  hostId,
  enrolment,
  onDone,
}: {
  readonly hostId: string;
  readonly enrolment: Enrolment;
  readonly onDone: () => void;
}) {
  const [method, setMethod] = useState('run');
  useLive('hosts');
  const { data: host } = useQuery(hostQuery(hostId));
  const { managerUrl, image, expiresAt } = enrolment;
  // The host may still have an older agent. The new one enrolled after this token was made.
  const connected =
    host?.state === 'online' && (host.agent?.enrolledAt ?? 0) > expiresAt - 15 * 60_000;

  return (
    <div className="grid grid-cols-1 gap-5">
      {isLocal(managerUrl) && (
        <p className="rounded-lg bg-warn-soft px-3 py-2 text-warn">
          The address of this manager is {managerUrl}, which only works on the same computer. Set
          LM_PUBLIC_URL before you connect another server.
        </p>
      )}
      {managerUrl.startsWith('http:') && !isLocal(managerUrl) && (
        <p className="rounded-lg bg-warn-soft px-3 py-2 text-warn">
          The manager does not use https, so the connection is not encrypted. The agent refuses this
          for public addresses. Use it only inside your own network or VPN.
        </p>
      )}
      {!image.includes('/') && (
        <section className="grid grid-cols-1 gap-2">
          <h3 className="font-medium">Build the image</h3>
          <p className="text-muted">
            There is no published agent image yet. Copy the source code of this version to the
            server, and run this in its main folder:
          </p>
          <Code label="Build command">{`docker build -f apps/agent/Dockerfile -t ${image} .`}</Code>
        </section>
      )}
      <section className="grid grid-cols-1 gap-3">
        <SelectField
          label="Start the agent with"
          value={method}
          onValueChange={setMethod}
          options={[
            { value: 'run', label: 'One command' },
            { value: 'compose', label: 'Docker Compose' },
          ]}
        />
        {method === 'run' ? (
          <Code label="Start command">{dockerCommand(enrolment)}</Code>
        ) : (
          <Code label="Compose file">{composeFile(enrolment)}</Code>
        )}
        <p className="text-muted">
          The token inside works once and expires <Time at={expiresAt} />. The agent can use Docker,
          which means full control of the server, so install it only on servers that this manager
          should run.
        </p>
      </section>
      <div aria-live="polite">
        {connected ? (
          <Badge tone="good" icon={statusIcons.ok}>
            {host.name} is connected
          </Badge>
        ) : (
          <Badge icon={statusIcons.working} spin>
            Waiting for the agent
          </Badge>
        )}
      </div>
      <DialogActions>
        <Button variant={connected ? 'primary' : 'secondary'} onClick={onDone}>
          {connected ? 'Done' : 'Close'}
        </Button>
      </DialogActions>
    </div>
  );
}
