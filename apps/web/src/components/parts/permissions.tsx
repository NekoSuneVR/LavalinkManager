'use client';

import {
  type Permission,
  permissionDescriptions,
  permissions as allPermissions,
} from '@lavalink-manager/shared';

import { Checkbox } from '@/components/ui/fields';

interface Group {
  readonly title: string;
  /** These belong to features that this version does not have yet. */
  readonly later?: boolean;
  readonly areas: readonly string[];
}

const groups: readonly Group[] = [
  { title: 'System', areas: ['system', 'encryption', 'jobs', 'audit'] },
  { title: 'Access', areas: ['users', 'owners', 'roles', 'api-keys', 'secrets'] },
  { title: 'Docker hosts', areas: ['hosts'] },
  { title: 'Versions and updates', areas: ['distributions', 'updates'] },
  { title: 'Lavalink', areas: ['instances', 'network'] },
  { title: 'Plugins and sources', later: true, areas: ['plugins', 'sources'] },
  { title: 'Operations', later: true, areas: ['monitoring', 'backups', 'notifications'] },
];

export const permissionGroups = groups.map((group) => ({
  ...group,
  permissions: allPermissions.filter((p) => group.areas.includes(p.split('.')[0] ?? '')),
}));

export function PermissionPicker({
  available,
  value,
  onChange,
  error,
}: {
  readonly available: readonly Permission[];
  readonly value: readonly Permission[];
  readonly onChange: (value: Permission[]) => void;
  readonly error?: string | undefined;
}) {
  return (
    <div className="grid gap-5">
      {error && (
        <p role="alert" className="text-bad">
          Choose at least one permission.
        </p>
      )}
      {permissionGroups.map(({ title, later, permissions }) => {
        const usable = permissions.filter((p) => available.includes(p));
        if (usable.length === 0) return null;
        const chosen = usable.filter((p) => value.includes(p));
        const others = value.filter((p) => !usable.includes(p));
        return (
          <fieldset key={title} className="grid gap-2.5">
            <legend className="sr-only">{title}</legend>
            <Checkbox
              label={<span className="font-medium">{title}</span>}
              {...(later ? { description: 'For features that are not in this version yet' } : {})}
              checked={
                chosen.length === usable.length ? true : chosen.length > 0 ? 'indeterminate' : false
              }
              onCheckedChange={(checked) => {
                onChange(checked ? [...others, ...usable] : others);
              }}
            />
            <div className="grid gap-2 pl-7 sm:grid-cols-2">
              {usable.map((permission) => (
                <Checkbox
                  key={permission}
                  label={permissionDescriptions[permission]}
                  checked={value.includes(permission)}
                  onCheckedChange={(checked) => {
                    onChange(
                      checked ? [...value, permission] : value.filter((p) => p !== permission),
                    );
                  }}
                />
              ))}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
