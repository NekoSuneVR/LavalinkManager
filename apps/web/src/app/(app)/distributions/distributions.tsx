'use client';

import {
  type Distribution,
  MAX_SERVER_JAR_BYTES,
  type Platform,
  type ReleaseDetails,
  saveDistributionSchema,
  savePlatformSchema,
  uploadJarQuerySchema,
} from '@lavalink-manager/shared';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Guard } from '@/components/parts/guard';
import { Button } from '@/components/ui/button';
import { type Column, Loaded, Table } from '@/components/ui/data';
import { Dialog, DialogActions, useConfirm } from '@/components/ui/dialog';
import { Badge, PageHeader, Section, statusIcons, Time } from '@/components/ui/display';
import { Checkbox, FormMessage, SwitchField, TextField } from '@/components/ui/fields';
import { MenuItem, RowMenu } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { megabytes } from '@/lib/format';
import { useAction, useForm } from '@/lib/hooks';
import { queries, useCan } from '@/lib/queries';

// Server builds ------------------------------------------------------------------------------------

function DistributionForm({
  distribution,
  onDone,
}: {
  readonly distribution: Distribution | null;
  readonly onDone: () => void;
}) {
  const [trusted, setTrusted] = useState(false);
  const form = useForm(saveDistributionSchema, async (body) => {
    await api(distribution ? `/distributions/${distribution.id}` : '/distributions', {
      method: distribution ? 'PUT' : 'POST',
      body,
    });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({
        ...Object.fromEntries(data),
        followsLavalinkVersions: data.get('followsLavalinkVersions') === 'on',
        trusted,
      }))}
    >
      <FormMessage>{form.errors.trusted ?? form.message}</FormMessage>
      <TextField
        label="Name"
        name="name"
        autoComplete="off"
        defaultValue={distribution?.name}
        error={form.errors.name}
      />
      <TextField
        label="GitHub repository"
        hint="Its releases become versions, for example owner/name. Leave it empty if there is none."
        name="repository"
        autoComplete="off"
        defaultValue={distribution?.repository ?? ''}
        error={form.errors.repository}
      />
      <TextField
        label="Container image"
        hint="Without a tag, for example ghcr.io/owner/name. It has to be public."
        name="image"
        autoComplete="off"
        defaultValue={distribution?.image ?? ''}
        error={form.errors.image}
      />
      <TextField
        label="Nightly tag"
        hint="Image tag that always has the latest code, if there is one"
        name="nightlyTag"
        autoComplete="off"
        defaultValue={distribution?.nightlyTag ?? ''}
        error={form.errors.nightlyTag}
      />
      <p className="text-muted">
        Leave the repository and image empty to upload JAR files yourself.
      </p>
      <SwitchField
        label="Same version numbers as Lavalink"
        hint="Version 4.3.0 of it is based on Lavalink 4.3.0. Only then can voice support be judged."
        name="followsLavalinkVersions"
        defaultChecked={distribution?.followsLavalinkVersions ?? false}
      />
      <Checkbox
        label="I trust this code"
        description="It runs on your servers and can read the settings and tokens of its instance."
        checked={trusted}
        onCheckedChange={setTrusted}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          {distribution ? 'Save' : 'Add build'}
        </Button>
      </DialogActions>
    </form>
  );
}

function UploadForm({ distribution }: { readonly distribution: Distribution }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const form = useForm(uploadJarQuerySchema, async (input) => {
    if (!file) return;
    const query = new URLSearchParams(
      Object.entries(input).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    const created = await api<ReleaseDetails>(
      `/distributions/${distribution.id}/files?${query.toString()}`,
      { method: 'POST', file },
    );
    router.push(`/versions/${created.id}`);
  });
  const read = (data: FormData) => {
    const text = (name: string) => {
      const value = data.get(name);
      return typeof value === 'string' && value.trim() !== '' ? value : undefined;
    };
    return { name: file?.name ?? '', version: text('version'), sha256: text('sha256') };
  };
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        if (file === null || file.size > MAX_SERVER_JAR_BYTES) {
          event.preventDefault();
          setProblem(
            file === null
              ? 'Choose a file.'
              : `The file is larger than ${megabytes(MAX_SERVER_JAR_BYTES)}.`,
          );
          return;
        }
        void form.submit(read)(event);
      }}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="JAR file"
        hint="The server itself, such as Lavalink.jar. Plugins do not belong here."
        type="file"
        accept=".jar"
        className="[&_input]:py-1.5"
        error={problem ?? undefined}
        onChange={(event) => {
          setFile(event.currentTarget.files?.[0] ?? null);
          setProblem(null);
        }}
      />
      <TextField
        label="Version"
        hint="Leave it empty to use the version that is written in the file"
        name="version"
        autoComplete="off"
        error={form.errors.version}
      />
      <TextField
        label="SHA-256 checksum"
        hint="Optional. The file is refused if it does not match."
        name="sha256"
        autoComplete="off"
        error={form.errors.sha256}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          Upload
        </Button>
      </DialogActions>
    </form>
  );
}

function CheckState({ check }: { readonly check: Distribution['check'] }) {
  if (check === null) return 'Uploaded by you';
  if (check.state === 'never') {
    return <Badge icon={statusIcons.waiting}>Not checked yet</Badge>;
  }
  if (check.state === 'ok') {
    return (
      <>
        Checked <Time at={check.succeededAt ?? 0} />
      </>
    );
  }
  return (
    <div className="grid justify-items-start gap-1">
      <Badge tone="warn" icon={statusIcons.warning}>
        {check.state === 'limited' ? 'Has to wait' : 'Check failed'}
      </Badge>
      <p className="max-w-xs text-muted break-words">{check.error}</p>
    </div>
  );
}

const buildColumns: Column<Distribution>[] = [
  {
    name: 'Build',
    cell: (item) => (
      <div>
        <p className="font-medium">{item.name}</p>
        <p className="text-muted">{item.builtIn ? 'Official' : 'Added by an administrator'}</p>
      </div>
    ),
  },
  {
    name: 'Source',
    cell: ({ repository, image }) => (
      <div className="font-mono text-xs break-all">
        {repository !== null && <p>github.com/{repository}</p>}
        {image !== null && <p>{image}</p>}
        {repository === null && image === null && 'JAR files'}
      </div>
    ),
  },
  { name: 'Versions', cell: ({ releaseCount }) => releaseCount },
  { name: 'Instances', cell: ({ instanceCount }) => instanceCount },
  { name: 'Last check', cell: ({ check }) => <CheckState check={check} /> },
];

function BuildActions({
  distribution,
  onEdit,
  onUpload,
}: {
  readonly distribution: Distribution;
  readonly onEdit: () => void;
  readonly onUpload: () => void;
}) {
  const confirm = useConfirm();
  const remove = useAction(
    () => api(`/distributions/${distribution.id}`, { method: 'DELETE' }),
    'Server build deleted',
  );
  if (distribution.builtIn) return null;
  return (
    <RowMenu label={`Actions for ${distribution.name}`}>
      {distribution.check === null && (
        <MenuItem icon={Upload} onSelect={onUpload}>
          Upload a JAR file
        </MenuItem>
      )}
      <MenuItem icon={Pencil} onSelect={onEdit}>
        Edit
      </MenuItem>
      <MenuItem
        icon={Trash2}
        danger
        onSelect={async () => {
          const sure = await confirm({
            title: `Delete ${distribution.name}?`,
            description:
              'The manager forgets its versions and deletes files that you uploaded for it.',
            action: 'Delete build',
            danger: true,
          });
          if (sure) remove.mutate();
        }}
      >
        Delete
      </MenuItem>
    </RowMenu>
  );
}

function Builds() {
  const can = useCan();
  const manage = can('distributions.manage');
  const distributions = useQuery(queries.distributions);
  const [editing, setEditing] = useState<Distribution | 'new' | null>(null);
  const [uploading, setUploading] = useState<Distribution | null>(null);
  const close = () => {
    setEditing(null);
  };
  const columns: Column<Distribution>[] = manage
    ? [
        ...buildColumns,
        {
          name: 'Actions',
          quiet: true,
          className: 'md:text-right',
          cell: (item) => (
            <BuildActions
              distribution={item}
              onEdit={() => {
                setEditing(item);
              }}
              onUpload={() => {
                setUploading(item);
              }}
            />
          ),
        },
      ]
    : buildColumns;
  return (
    <>
      <Section
        flush
        title="Server builds"
        description="Official Lavalink, and any fork, image or JAR file that you add. An instance never switches between builds by itself."
        action={
          manage && (
            <Button
              onClick={() => {
                setEditing('new');
              }}
            >
              <Plus aria-hidden />
              Add build
            </Button>
          )
        }
      >
        <Loaded query={distributions}>
          {(rows) => <Table label="Server builds" columns={columns} rows={rows} />}
        </Loaded>
      </Section>
      <Dialog
        open={editing !== null}
        onClose={close}
        title={
          editing === null || editing === 'new' ? 'Add a server build' : `Edit ${editing.name}`
        }
      >
        {editing !== null && (
          <DistributionForm distribution={editing === 'new' ? null : editing} onDone={close} />
        )}
      </Dialog>
      <Dialog
        open={uploading !== null}
        onClose={() => {
          setUploading(null);
        }}
        title={`Upload a version of ${uploading?.name ?? ''}`}
      >
        {uploading && <UploadForm distribution={uploading} />}
      </Dialog>
    </>
  );
}

// Voice platforms ----------------------------------------------------------------------------------

const words = (value: FormDataEntryValue | null): string[] =>
  typeof value === 'string' ? value.split(/[\s,]+/).filter((word) => word !== '') : [];

function PlatformForm({
  platform,
  onDone,
}: {
  readonly platform: Platform | null;
  readonly onDone: () => void;
}) {
  const form = useForm(savePlatformSchema, async (body) => {
    await api(platform ? `/platforms/${platform.id}` : '/platforms', {
      method: platform ? 'PUT' : 'POST',
      body,
    });
    onDone();
  });
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={form.submit((data) => ({
        name: data.get('name'),
        requiredPlugins: words(data.get('requiredPlugins')),
        extraWebSocketPaths: words(data.get('extraWebSocketPaths')),
      }))}
    >
      <FormMessage>{form.message}</FormMessage>
      <TextField
        label="Name"
        name="name"
        autoComplete="off"
        defaultValue={platform?.name}
        error={form.errors.name}
      />
      <TextField
        label="Required plugins"
        hint="Maven names such as com.example:plugin, separated by spaces"
        name="requiredPlugins"
        autoComplete="off"
        defaultValue={platform?.requiredPlugins.join(' ')}
        error={form.errors.requiredPlugins}
      />
      <TextField
        label="Extra WebSocket paths"
        hint="Paths that a reverse proxy must pass on as well, separated by spaces"
        name="extraWebSocketPaths"
        autoComplete="off"
        defaultValue={platform?.extraWebSocketPaths.join(' ')}
        error={form.errors.extraWebSocketPaths}
      />
      <DialogActions>
        <Button type="submit" variant="primary" pending={form.pending}>
          {platform ? 'Save' : 'Add platform'}
        </Button>
      </DialogActions>
    </form>
  );
}

const list = (items: readonly string[]) =>
  items.length === 0 ? (
    '–'
  ) : (
    <span className="font-mono text-xs break-all">{items.join(', ')}</span>
  );

const platformColumns: Column<Platform>[] = [
  {
    name: 'Platform',
    cell: (item) => (
      <div>
        <p className="font-medium">{item.name}</p>
        <p className="text-muted">
          {item.builtIn ? 'Voice support is checked' : 'Voice support cannot be checked'}
        </p>
      </div>
    ),
  },
  { name: 'Required plugins', cell: ({ requiredPlugins }) => list(requiredPlugins) },
  { name: 'Extra WebSocket paths', cell: ({ extraWebSocketPaths }) => list(extraWebSocketPaths) },
  { name: 'Instances', cell: ({ instanceCount }) => instanceCount },
];

function PlatformActions({
  platform,
  onEdit,
}: {
  readonly platform: Platform;
  readonly onEdit: () => void;
}) {
  const confirm = useConfirm();
  const remove = useAction(
    () => api(`/platforms/${platform.id}`, { method: 'DELETE' }),
    'Platform deleted',
  );
  if (platform.builtIn) return null;
  return (
    <RowMenu label={`Actions for ${platform.name}`}>
      <MenuItem icon={Pencil} onSelect={onEdit}>
        Edit
      </MenuItem>
      <MenuItem
        icon={Trash2}
        danger
        onSelect={async () => {
          const sure = await confirm({
            title: `Delete ${platform.name}?`,
            description: 'You can add it again later.',
            action: 'Delete platform',
            danger: true,
          });
          if (sure) remove.mutate();
        }}
      >
        Delete
      </MenuItem>
    </RowMenu>
  );
}

function Platforms() {
  const can = useCan();
  const manage = can('distributions.manage');
  const platforms = useQuery(queries.platforms);
  const [editing, setEditing] = useState<Platform | 'new' | null>(null);
  const close = () => {
    setEditing(null);
  };
  const columns: Column<Platform>[] = manage
    ? [
        ...platformColumns,
        {
          name: 'Actions',
          quiet: true,
          className: 'md:text-right',
          cell: (item) => (
            <PlatformActions
              platform={item}
              onEdit={() => {
                setEditing(item);
              }}
            />
          ),
        },
      ]
    : platformColumns;
  return (
    <>
      <Section
        flush
        title="Voice platforms"
        description="Services whose voice channels an instance serves. One instance can serve several."
        action={
          manage && (
            <Button
              onClick={() => {
                setEditing('new');
              }}
            >
              <Plus aria-hidden />
              Add platform
            </Button>
          )
        }
      >
        <Loaded query={platforms}>
          {(rows) => <Table label="Voice platforms" columns={columns} rows={rows} />}
        </Loaded>
      </Section>
      <Dialog
        open={editing !== null}
        onClose={close}
        title={
          editing === null || editing === 'new' ? 'Add a voice platform' : `Edit ${editing.name}`
        }
      >
        {editing !== null && (
          <PlatformForm platform={editing === 'new' ? null : editing} onDone={close} />
        )}
      </Dialog>
    </>
  );
}

export function DistributionsPage() {
  return (
    <Guard permission="updates.read" host="any">
      <PageHeader
        title="Builds and platforms"
        description="Which Lavalink servers can be installed, and which voice services they can serve."
      />
      <Builds />
      <Platforms />
    </Guard>
  );
}
