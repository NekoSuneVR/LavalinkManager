import type { AuditEntry } from '@lavalink-manager/shared';

import { jobTitle } from './job-text';

/** Written after the name of the person. `%` is replaced with the name of the target. */
const actions: Record<string, string> = {
  'account.identity-linked': 'linked a sign-in provider',
  'account.identity-unlinked': 'unlinked a sign-in provider',
  'account.password-changed': 'changed their password',
  'account.profile-changed': 'changed their name',
  'account.recovery-codes-replaced': 'made new recovery codes',
  'account.session-ended': 'ended one of their sessions',
  'account.two-factor-disabled': 'turned off two-factor',
  'account.two-factor-enabled': 'turned on two-factor',
  'api-key.created': 'created the API key %',
  'api-key.revoked': 'revoked the API key %',
  'audit.exported': 'exported the audit log',
  'auth.sign-in-failed': 'failed to sign in as %',
  'auth.signed-in': 'signed in',
  'auth.signed-out': 'signed out',
  'distribution.created': 'added the server build %',
  'distribution.deleted': 'deleted the server build %',
  'distribution.updated': 'changed the server build %',
  'encryption.secrets-rewrapped': 'moved secrets to the current encryption key',
  'host.address-added': 'added an address to %',
  'host.address-removed': 'removed an address from %',
  'host.port-range-changed': 'changed the port range of %',
  'host.port-released': 'released a port on %',
  'host.port-reserved': 'reserved a port on %',
  'host.agent-enrolled': 'connected an agent to the host %',
  'host.agent-revoked': 'shut out the agent of %',
  'host.created': 'added the host %',
  'host.deleted': 'removed the host %',
  'host.renamed': 'renamed the host %',
  'host.token-created': 'made an enrolment token for %',
  'instance.apply': 'applied changes to the instance %',
  'instance.created': 'created the instance %',
  'instance.deleted': 'deleted the instance %',
  'instance.exposed': 'opened the instance % to the internet',
  'instance.kill': 'forced the instance % to stop',
  'instance.password-changed': 'changed the password of the instance %',
  'instance.password-viewed': 'looked at the password of the instance %',
  'instance.rebuild': 'updated the container of the instance %',
  'instance.recreate': 'made a new container for the instance %',
  'instance.restart': 'restarted the instance %',
  'instance.settings-changed': 'changed the settings of the instance %',
  'instance.start': 'started the instance %',
  'instance.stop': 'stopped the instance %',
  'instance.updated': 'changed the details of the instance %',
  'instance-group.created': 'created the group %',
  'instance-group.deleted': 'deleted the group %',
  'instance-group.renamed': 'renamed the group %',
  'network.created': 'created the network %',
  'network.deleted': 'deleted the network %',
  'job.cancelled': 'cancelled the job %',
  'job.retried': 'retried the job %',
  'job.started': 'started the job %',
  'platform.created': 'added the voice platform %',
  'platform.deleted': 'deleted the voice platform %',
  'platform.updated': 'changed the voice platform %',
  'role.created': 'created the role %',
  'role.deleted': 'deleted the role %',
  'role.updated': 'changed the role %',
  'secret.created': 'added the secret %',
  'secret.replaced': 'replaced the secret %',
  'secret.revoked': 'revoked the secret %',
  'settings.retention-changed': 'changed how long records are kept',
  'setup.completed': 'completed the setup',
  'sign-in-provider.created': 'added the sign-in provider %',
  'sign-in-provider.deleted': 'deleted the sign-in provider %',
  'sign-in-provider.updated': 'changed the sign-in provider %',
  'user.created': 'created the user %',
  'user.deleted': 'deleted the user %',
  'user.password-reset': 'reset the password of %',
  'user.two-factor-removed': 'removed two-factor from %',
  'user.updated': 'changed the user %',
  'version.deleted': 'deleted the uploaded version %',
  'version.uploaded': 'uploaded %',
};

/** An action without a text yet is shown by its code. */
export function auditText({ action, targetName, targetType }: AuditEntry): string {
  const target = targetName && targetType === 'job' ? `“${jobTitle(targetName)}”` : targetName;
  return (
    actions[action]?.replace('%', () => target ?? 'an unknown user') ??
    (target ? `${action}: ${target}` : action)
  );
}

export const auditActor = ({ actorType, actorName }: AuditEntry): string =>
  actorType === 'anonymous' ? 'Someone' : actorName;

export const auditCategories = [
  { value: 'all', label: 'All actions' },
  { value: 'auth.', label: 'Signing in' },
  { value: 'account.', label: 'Own account' },
  { value: 'host.', label: 'Docker hosts' },
  { value: 'instance.', label: 'Instances' },
  { value: 'instance-group.', label: 'Groups of instances' },
  { value: 'network.', label: 'Docker networks' },
  { value: 'version.', label: 'Uploaded versions' },
  { value: 'distribution.', label: 'Server builds' },
  { value: 'platform.', label: 'Voice platforms' },
  { value: 'user.', label: 'Users' },
  { value: 'role.', label: 'Roles' },
  { value: 'api-key.', label: 'API keys' },
  { value: 'secret.', label: 'Secrets' },
  { value: 'sign-in-provider.', label: 'Sign-in providers' },
  { value: 'job.', label: 'Jobs' },
  { value: 'settings.', label: 'Settings' },
];
