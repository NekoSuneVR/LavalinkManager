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
  'encryption.secrets-rewrapped': 'moved secrets to the current encryption key',
  'job.cancelled': 'cancelled the job %',
  'job.retried': 'retried the job %',
  'job.started': 'started the job %',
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
  { value: 'user.', label: 'Users' },
  { value: 'role.', label: 'Roles' },
  { value: 'api-key.', label: 'API keys' },
  { value: 'secret.', label: 'Secrets' },
  { value: 'sign-in-provider.', label: 'Sign-in providers' },
  { value: 'job.', label: 'Jobs' },
  { value: 'settings.', label: 'Settings' },
];
