'use client';

import type { Instance } from '@lavalink-manager/shared';

import {
  JavaPart,
  ProxyPart,
  ResourcesPart,
  SoftwarePart,
  StoragePart,
} from '@/components/parts/instance-form';
import { Section } from '@/components/ui/display';

import { type Editor, ReadOnlyNote, SaveBar } from './editor';

export function SettingsTab({
  instance,
  editor,
}: {
  readonly instance: Instance;
  readonly editor: Editor;
}) {
  const { part, mayEdit } = editor;
  return (
    <>
      {!mayEdit && (
        <ReadOnlyNote>You can look at these settings, but not change them.</ReadOnlyNote>
      )}
      <fieldset disabled={!mayEdit} className="grid min-w-0 grid-cols-1 gap-5">
        <Section title="Software">
          <SoftwarePart {...part} />
        </Section>
        <Section title="Resources">
          <ResourcesPart {...part} />
        </Section>
        <Section title="Java and environment">
          <JavaPart {...part} />
        </Section>
        <Section title="Storage">
          <StoragePart {...part} />
        </Section>
        <Section title="Proxy">
          <ProxyPart
            {...part}
            hasPassword={instance.hasProxyPassword}
            password={editor.proxyPassword}
            onPassword={editor.setProxyPassword}
          />
        </Section>
      </fieldset>
      <SaveBar instance={instance} editor={editor} />
    </>
  );
}
