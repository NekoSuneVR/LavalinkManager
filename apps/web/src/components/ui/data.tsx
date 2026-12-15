'use client';

import type { UseInfiniteQueryResult, UseQueryResult } from '@tanstack/react-query';
import { CircleAlert, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { ApiError, messageOf } from '@/lib/api';
import { cn } from '@/lib/cn';

import { Button } from './button';

export function Empty({
  icon: Icon,
  title,
  children,
}: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="grid justify-items-center gap-1 px-6 py-12 text-center">
      <Icon className="mb-2 size-6 text-muted" aria-hidden />
      <p className="font-medium">{title}</p>
      {children && <div className="max-w-sm text-muted">{children}</div>}
    </div>
  );
}

export function Failure({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  return (
    <div role="alert" className="grid justify-items-center gap-1 px-6 py-12 text-center">
      <CircleAlert className="mb-2 size-6 text-bad" aria-hidden />
      <p className="font-medium">Could not load this</p>
      <p className="max-w-sm text-muted">{messageOf(error)}</p>
      {error instanceof ApiError && error.requestId && (
        <p className="font-mono text-xs text-muted">Request {error.requestId}</p>
      )}
      <Button className="mt-3" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function Loading({ rows = 4 }: { readonly rows?: number }) {
  return (
    <div role="status" className="grid gap-3 p-5">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="h-5 animate-pulse rounded bg-raised"
          style={{ width: `${92 - index * 13}%` }}
        />
      ))}
    </div>
  );
}

/** Shows the loading, error or loaded state of a request. */
export function Loaded<T>({
  query,
  rows,
  children,
}: {
  readonly query: UseQueryResult<T>;
  readonly rows?: number;
  readonly children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  if (query.isError) {
    return <Failure error={query.error} onRetry={() => void query.refetch()} />;
  }
  return <Loading {...(rows ? { rows } : {})} />;
}

export interface Column<T> {
  readonly name: string;
  readonly cell: (row: T) => ReactNode;
  /** Hides the name, for example above a column of buttons. */
  readonly quiet?: boolean;
  readonly className?: string;
}

/** A table that turns into a list of cards on small screens. */
export function Table<T extends { readonly id: string }>({
  label,
  columns,
  rows,
}: {
  readonly label: string;
  readonly columns: readonly Column<T>[];
  readonly rows: readonly T[];
}) {
  // Roles are repeated because browsers drop them when CSS changes how a table is displayed.
  return (
    <table role="table" aria-label={label} className="stack-table w-full border-collapse">
      <thead role="rowgroup">
        <tr role="row" className="border-b text-left text-muted">
          {columns.map((column) => (
            <th
              key={column.name}
              role="columnheader"
              scope="col"
              className="px-5 py-2.5 font-normal whitespace-nowrap"
            >
              <span className={cn(column.quiet && 'sr-only')}>{column.name}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="divide-y">
        {rows.map((row) => (
          <tr key={row.id} role="row">
            {columns.map((column) => (
              <td
                key={column.name}
                role="cell"
                data-label={column.quiet ? undefined : column.name}
                className={cn('px-5 py-3 align-middle', column.className)}
              >
                {column.cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A table that loads page by page. */
export function PagedTable<T extends { readonly id: string }>({
  query,
  empty,
  ...table
}: {
  readonly query: UseInfiniteQueryResult<{ pages: { items: T[] }[] }>;
  readonly empty: ReactNode;
  readonly label: string;
  readonly columns: readonly Column<T>[];
}) {
  if (!query.data) {
    return query.isError ? (
      <Failure error={query.error} onRetry={() => void query.refetch()} />
    ) : (
      <Loading rows={6} />
    );
  }
  const rows = query.data.pages.flatMap((page) => page.items);
  if (rows.length === 0) return empty;
  return (
    <>
      <Table rows={rows} {...table} />
      {query.hasNextPage && (
        <div className="flex justify-center border-t p-3">
          <Button
            variant="ghost"
            pending={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Show more
          </Button>
        </div>
      )}
    </>
  );
}
