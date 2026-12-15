'use client';

import {
  changeInstanceSchema,
  checkInstanceSchema,
  type Instance,
  isExposed,
} from '@lavalink-manager/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

import { useMayOperate } from '@/components/parts/instance-actions';
import { CheckResult, ConfirmExposure, type PartProps } from '@/components/parts/instance-form';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/display';
import { FormMessage } from '@/components/ui/fields';
import { api, messageOf } from '@/lib/api';
import { useSettled } from '@/lib/hooks';
import { type Draft, errorFinder, fromDraft, runOf, toDraft } from '@/lib/instance-draft';
import { instanceCheckQuery, instanceQuery, useCan } from '@/lib/queries';

/** The settings as somebody changes them, until they are saved. */
export function useEditor(instance: Instance) {
  const can = useCan();
  const client = useQueryClient();
  const [base, setBase] = useState(instance);
  const [draft, setDraft] = useState<Draft>(() => toDraft(runOf(instance)));
  const [isDirty, setDirty] = useState(false);
  const [proxyPassword, setProxyPassword] = useState('');
  const [confirmExposure, setConfirmExposure] = useState(false);
  const [tried, setTried] = useState(false);

  const restart = (from: Instance) => {
    setBase(from);
    setDraft(toDraft(runOf(from)));
    setDirty(false);
    setProxyPassword('');
    setConfirmExposure(false);
    setTried(false);
  };
  // Somebody else saved. Shown at once, unless that would throw away what is typed here.
  if (instance.revision > base.revision && !isDirty) restart(instance);

  const mayEdit = can('instances.manage', instance.host.id, instance.id);
  const ownPassword = draft.proxyUser.trim() === '' ? null : proxyPassword || undefined;
  const parsed = changeInstanceSchema.safeParse({
    ...fromDraft(draft),
    revision: base.revision,
    proxyPassword: draft.useProxy ? ownPassword : undefined,
    confirmExposure,
  });

  const settled = useSettled(draft);
  const asked = checkInstanceSchema.safeParse({
    hostId: instance.host.id,
    instanceId: instance.id,
    ...fromDraft(settled),
  });
  const check = useQuery(
    instanceCheckQuery(isDirty && mayEdit && asked.success ? asked.data : null),
  );
  const result = isDirty && asked.success ? check.data : undefined;
  // If the check itself fails, saving stays possible: the API looks at everything again.
  const isCurrent = settled === draft && !check.isPlaceholderData && !check.isLoading;
  const agreed = new Set(base.bindings.map(({ address }) => address));
  const needsConfirmation =
    result?.bindings.some(({ address }) => isExposed(address) && !agreed.has(address)) ?? false;

  const save = useMutation({
    mutationFn: async (apply: boolean) => {
      if (!parsed.success) return;
      const body = { ...parsed.data, apply };
      const path = `/instances/${instance.id}/settings`;
      const saved = await api<Instance>(path, { method: 'PUT', body });
      client.setQueryData(instanceQuery(instance.id).queryKey, saved);
      restart(saved);
      toast.success(apply ? 'Saved. The instance is being changed.' : 'Saved');
    },
  });

  const part: PartProps = {
    draft,
    onChange: (change) => {
      setDraft((before) => ({ ...before, ...change }));
      setDirty(true);
      save.reset();
    },
    errorOf: errorFinder(tried ? parsed.error?.issues : undefined),
  };
  return {
    part,
    mayEdit,
    isDirty,
    proxyPassword,
    setProxyPassword: (value: string) => {
      setProxyPassword(value);
      setDirty(true);
      save.reset();
    },
    confirmExposure,
    setConfirmExposure,
    needsConfirmation,
    result,
    isOutdated: instance.revision > base.revision,
    isBlocked:
      !isCurrent ||
      (result !== undefined && result.problems.length > 0) ||
      (needsConfirmation && !confirmExposure),
    isValid: parsed.success,
    hasErrors: tried && !parsed.success,
    save,
    submit: (apply: boolean) => {
      setTried(true);
      if (parsed.success) save.mutate(apply);
    },
    discard: () => {
      save.reset();
      restart(instance);
    },
  };
}
export type Editor = ReturnType<typeof useEditor>;

/** Appears as soon as something was changed. */
export function SaveBar({
  instance,
  editor,
}: {
  readonly instance: Instance;
  readonly editor: Editor;
}) {
  const mayOperate = useMayOperate();
  const { save, isDirty, isOutdated, isBlocked, isValid, hasErrors, result } = editor;
  if (!editor.mayEdit || !isDirty) return null;
  const isRunning = instance.state === 'running' || instance.state === 'restarting';
  const canApply = isRunning && mayOperate(instance) && instance.activity === null;
  const button = (apply: boolean, label: string) => (
    <Button
      variant={apply || !canApply ? 'primary' : 'secondary'}
      disabled={(isValid && isBlocked) || isOutdated}
      pending={save.isPending && save.variables === apply}
      onClick={() => {
        editor.submit(apply);
      }}
    >
      {label}
    </Button>
  );
  return (
    <Section
      title="Changes that are not saved"
      description={
        isRunning &&
        'Nothing changes for the running server until you apply them. Music stops for a moment then.'
      }
    >
      <div className="grid gap-4">
        {isOutdated && (
          <FormMessage>
            Somebody else changed this instance in the meantime. Discard your changes to see theirs.
          </FormMessage>
        )}
        {hasErrors && (
          <FormMessage>Correct the marked fields first. Look at both tabs.</FormMessage>
        )}
        {save.isError && <FormMessage>{messageOf(save.error)}</FormMessage>}
        {result && <CheckResult check={result} />}
        {editor.needsConfirmation && (
          <ConfirmExposure checked={editor.confirmExposure} onChange={editor.setConfirmExposure} />
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={editor.discard}>
            Discard
          </Button>
          {button(false, canApply ? 'Save for the next start' : 'Save')}
          {canApply && button(true, 'Save and apply now')}
        </div>
      </div>
    </Section>
  );
}

export const ReadOnlyNote = ({ children }: { readonly children: string }) => (
  <p className="rounded-xl bg-raised px-5 py-3 text-muted">{children}</p>
);
