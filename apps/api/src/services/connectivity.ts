import { connect } from 'node:net';

import {
  type Connectivity,
  exposureOf,
  type Host,
  type Instance,
  type InstanceStatus,
  isIpv6,
  socketText,
} from '@lavalink-manager/shared';

type Result = Connectivity['results'][number];
const CONNECT_MS = 4000;
const MAX_TARGETS = 6;

/** Opens a connection and closes it again. Nothing is sent. */
const tryConnect = (address: string, port: number) =>
  new Promise<'reachable' | 'refused' | 'no-answer'>((resolve) => {
    const socket = connect({ host: address, port });
    const finish = (outcome: 'reachable' | 'refused' | 'no-answer') => {
      socket.destroy();
      resolve(outcome);
    };
    socket.setTimeout(CONNECT_MS, () => {
      finish('no-answer');
    });
    socket.on('connect', () => {
      finish('reachable');
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      finish(error.code === 'ECONNREFUSED' ? 'refused' : 'no-answer');
    });
  });

const explanations = {
  reachable: 'A connection works.',
  refused: 'The host answered that nothing listens there.',
  'no-answer': 'Nothing came back. A firewall may drop the connection, or there is no route.',
};

/** Addresses to try for one port. Only those that the host itself reported. */
function targetsOf(address: string, host: Host): string[] {
  const exposure = exposureOf(address);
  if (exposure === 'local') return [];
  if (exposure !== 'all') return [address];
  const reported = (host.report?.addresses ?? []).filter(
    ({ kind }) => kind !== 'docker' && kind !== 'link-local',
  );
  return reported
    .map((item) => item.address)
    .filter((item) => address === '::' || isIpv6(item) === isIpv6(address));
}

/** Tries the ports of an instance from where the manager and its agent are. */
export async function testConnectivity(
  instance: Instance,
  host: Host,
  /** What Lavalink just answered to the agent. */
  state: InstanceStatus['state'],
): Promise<Connectivity> {
  const results: Result[] = [];
  const findings: Connectivity['findings'] = [];
  const bindings = instance.deployed?.bindings ?? [];

  results.push({
    from: 'host',
    target: instance.deployed?.containerName ?? instance.name,
    outcome: state === 'answers' ? 'reachable' : state,
    explanation: {
      answers: 'Lavalink answers the agent.',
      unauthorised: 'Lavalink answers, but refuses its password.',
      refused: 'The container runs, but Lavalink does not listen.',
      'no-answer': 'The agent has no way into the network of this container.',
    }[state],
  });

  for (const { address, port, protocol } of bindings) {
    const target = socketText(address, port);
    const skip = (explanation: string) => {
      results.push({ from: 'manager', target, outcome: 'not-tested', explanation });
    };
    if (protocol === 'udp') {
      skip('UDP has no connections, so this cannot be tested.');
      continue;
    }
    const targets = targetsOf(address, host);
    if (targets.length === 0) {
      skip(
        exposureOf(address) === 'local'
          ? 'Only programs on the host itself can use this address. That is intended.'
          : 'The host reported no address to try.',
      );
    }
    const tried = await Promise.all(
      targets.slice(0, MAX_TARGETS).map(async (item): Promise<Result> => {
        const outcome = await tryConnect(item, port);
        return {
          from: 'manager',
          target: socketText(item, port),
          outcome,
          explanation: explanations[outcome],
        };
      }),
    );
    results.push(...tried);
  }

  const isOnHost = instance.settings.network.mode === 'host';
  const exposed = bindings.filter(({ exposure }) => exposure === 'public' || exposure === 'all');
  if (exposed.length > 0 && !isOnHost) {
    findings.push({
      level: 'warning',
      text: 'Docker writes its own firewall rules. Ports that it publishes are open even if ufw or firewalld on the host say otherwise.',
    });
  }
  if (exposed.length > 0 && isOnHost) {
    findings.push({
      level: 'info',
      text: 'In the network of the host, its own firewall decides who can connect.',
    });
  }
  if (exposed.length > 0) {
    findings.push({
      level: 'warning',
      text: 'Lavalink sends its password without encryption. Put a reverse proxy with HTTPS in front of it, or use a VPN.',
    });
  }
  if (bindings.some(({ exposure }) => exposure !== 'local')) {
    findings.push({
      level: 'info',
      text: 'This was tried from where the manager runs, not from the internet. A firewall of your hosting provider or router cannot be seen from here.',
    });
  }
  if (bindings.length === 0) {
    findings.push({
      level: 'info',
      text: 'No port is published, so only containers in the same Docker network can connect.',
    });
  }
  const docker = host.report?.docker;
  if (docker?.state === 'ready' && docker.rootless) {
    findings.push({
      level: 'info',
      text: 'Docker runs without root rights here. The agent can then often not reach containers directly, although the published ports work.',
    });
  }
  if (instance.pending.includes('network')) {
    findings.push({
      level: 'info',
      text: 'There are network settings that are not in use yet. The ports that are in use now were tested.',
    });
  }
  return { checkedAt: Date.now(), results, findings };
}
