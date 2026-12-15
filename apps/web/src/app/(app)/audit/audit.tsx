'use client';

import type { AuditEntry } from '@lavalink-manager/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Download, ScrollText, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';

import { auditActor, auditCategories, auditText } from '@/components/parts/audit-text';
import { Guard } from '@/components/parts/guard';
import { Button } from '@/components/ui/button';
import { type Column, Empty, PagedTable } from '@/components/ui/data';
import { Dialog } from '@/components/ui/dialog';
import { Badge, Facts, PageHeader, Section, statusIcons, Time } from '@/components/ui/display';
import { Select } from '@/components/ui/fields';
import { Menu, MenuItem } from '@/components/ui/menu';
import { fullTime } from '@/lib/format';
import { auditQuery } from '@/lib/queries';

const actorTypes: Record<AuditEntry['actorType'], string> = {
  user: 'User',
  'api-key': 'API key',
  system: 'This server',
  anonymous: 'Not signed in',
};

function AuditLog() {
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('all');
  const [result, setResult] = useState('all');
  const [selected, setSelected] = useState<AuditEntry | null>(null);
  const filter = {
    search: useDeferredValue(search.trim()),
    action: action === 'all' ? '' : action,
    result: result === 'all' ? '' : result,
  };
  const query = useInfiniteQuery(auditQuery(filter));

  const save = (format: string) => {
    const used = Object.entries(filter).filter(([, value]) => value);
    const parameters = new URLSearchParams([...used, ['format', format]]);
    // The answer is a download, so the page stays open.
    location.assign(`/api/v1/audit/export?${parameters.toString()}`);
  };

  const columns: Column<AuditEntry>[] = [
    {
      name: 'What happened',
      cell: (entry) => (
        <button
          type="button"
          className="text-left hover:underline"
          onClick={() => {
            setSelected(entry);
          }}
        >
          <span className="font-medium">{auditActor(entry)}</span> {auditText(entry)}
        </button>
      ),
    },
    {
      name: 'Result',
      cell: (entry) =>
        entry.result === 'success' ? (
          <Badge tone="good" icon={statusIcons.ok}>
            Done
          </Badge>
        ) : (
          <Badge tone="bad" icon={statusIcons.failed}>
            Refused
          </Badge>
        ),
    },
    { name: 'Address', cell: (entry) => <code className="text-xs">{entry.ip ?? '–'}</code> },
    { name: 'When', cell: (entry) => <Time at={entry.at} /> },
  ];

  return (
    <>
      <PageHeader title="Audit log" description="Who changed what, and who tried to sign in.">
        <Menu
          trigger={
            <Button>
              <Download aria-hidden />
              Export
            </Button>
          }
        >
          {['csv', 'json'].map((format) => (
            <MenuItem
              key={format}
              icon={Download}
              onSelect={() => {
                save(format);
              }}
            >
              {format.toUpperCase()} with these filters
            </MenuItem>
          ))}
        </Menu>
      </PageHeader>
      <Section
        flush
        title="Entries"
        action={
          <div className="flex flex-wrap gap-2">
            <div className="relative">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted"
              />
              <input
                type="search"
                aria-label="Search by name or action"
                placeholder="Name or action"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
                className="h-9 w-52 rounded-lg border border-line-strong bg-surface pr-3 pl-9"
              />
            </div>
            <Select
              aria-label="Kind of action"
              className="w-40"
              value={action}
              onValueChange={setAction}
              options={auditCategories}
            />
            <Select
              aria-label="Result"
              className="w-32"
              value={result}
              onValueChange={setResult}
              options={[
                { value: 'all', label: 'All results' },
                { value: 'success', label: 'Done' },
                { value: 'failure', label: 'Refused' },
              ]}
            />
          </div>
        }
      >
        <PagedTable
          label="Audit log"
          query={query}
          columns={columns}
          empty={
            <Empty icon={ScrollText} title="Nothing matches">
              Try another search or fewer filters.
            </Empty>
          }
        />
      </Section>
      <Dialog
        open={selected !== null}
        onClose={() => {
          setSelected(null);
        }}
        title="Audit entry"
      >
        {selected && (
          <div className="grid gap-4">
            <p>
              <span className="font-medium">{auditActor(selected)}</span> {auditText(selected)}
            </p>
            <Facts
              items={[
                ['When', fullTime(selected.at)],
                ['Done by', `${selected.actorName} (${actorTypes[selected.actorType]})`],
                ['Address', selected.ip ?? 'None'],
                ['Action', <code key="action">{selected.action}</code>],
                ['Target ID', <code key="target">{selected.targetId ?? 'None'}</code>],
              ]}
            />
            {Object.keys(selected.details).length > 0 && (
              <pre className="overflow-x-auto rounded-lg bg-raised p-3 font-mono text-xs">
                {JSON.stringify(selected.details, null, 2)}
              </pre>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}

export function Audit() {
  return (
    <Guard permission="audit.read">
      <AuditLog />
    </Guard>
  );
}
