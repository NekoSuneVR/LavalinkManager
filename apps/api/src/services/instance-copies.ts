import {
  type Binding,
  type Host,
  type Instance,
  type InstanceExport,
  type InstanceRun,
  isExposed,
  normaliseAddress,
  type UsedBinding,
} from '@lavalink-manager/shared';

const LOOPBACK = '127.0.0.1';
const anyAddress = new Set(['0.0.0.0', '::']);

/** Addresses that exist on every host. The others belong to one host only. */
const existsOn = (host: Host, address: string) =>
  address === LOOPBACK ||
  address === '::1' ||
  anyAddress.has(address) ||
  (host.report?.addresses ?? []).some((item) => normaliseAddress(item.address) === address);

/** Ports that are the same as that of Lavalink are written as "the port of Lavalink". */
const toBinding = (binding: UsedBinding, { settings }: Instance): Binding => ({
  address: binding.address,
  port: binding.port,
  containerPort:
    settings.network.mode === 'host' || binding.containerPort === settings.serverPort
      ? null
      : binding.containerPort,
  protocol: binding.protocol,
});

/**
 * Settings for a second instance. It gets ports of its own, and a fixed address stays with the
 * original. Public access is never copied, because somebody has to decide that each time.
 */
export function copyOf(instance: Instance, host: Host): InstanceRun {
  const { settings, software, bindings } = instance;
  const { network } = settings;
  const isSameHost = instance.host.id === host.id;
  const keepsNetwork = network.mode !== 'custom' || isSameHost;
  return {
    software,
    settings: {
      ...settings,
      network: keepsNetwork
        ? { ...network, ipv4: null, ipv6: null, aliases: [] }
        : { ...network, mode: 'bridge', networkId: null, ipv4: null, ipv6: null, aliases: [] },
    },
    bindings: bindings.map((binding) => ({
      ...toBinding(binding, instance),
      address:
        isExposed(binding.address) || !existsOn(host, binding.address) ? LOOPBACK : binding.address,
      port: null,
    })),
  };
}

/** Without passwords, so that the file can be shared. */
export function exportOf(instance: Instance): InstanceExport {
  const { name, description, tags, software, settings, bindings } = instance;
  return {
    format: 'lavalink-manager-instance',
    version: 1,
    exportedAt: new Date().toISOString(),
    name,
    description,
    tags,
    software,
    settings,
    bindings: bindings.map((binding) => toBinding(binding, instance)),
  };
}

/** A network of its own has another ID here, so that choice has to be made again. */
export function importedRun(
  { software, settings, bindings }: InstanceExport,
  host: Host,
): InstanceRun {
  const { network } = settings;
  return {
    software,
    settings: {
      ...settings,
      network:
        network.mode === 'custom'
          ? { ...network, mode: 'bridge', networkId: null, ipv4: null, ipv6: null, aliases: [] }
          : network,
    },
    bindings: bindings.map((binding) =>
      existsOn(host, binding.address) ? binding : { ...binding, address: LOOPBACK },
    ),
  };
}
