import type { Redactor } from '@lavalink-manager/crypto';
import { type Db, newId, type Row, sql } from '@lavalink-manager/db';
import type { AuditEntry, auditFilterSchema, Page } from '@lavalink-manager/shared';
import type { z } from 'zod';

export interface Actor {
  readonly type: AuditEntry['actorType'];
  readonly id: string | null;
  readonly name: string;
  readonly ip: string | null;
}

export const systemActor: Actor = { type: 'system', id: null, name: 'System', ip: null };

export interface AuditEvent {
  readonly actor: Actor;
  /** `resource.verb`, for example `user.created`. */
  readonly action: string;
  readonly result?: AuditEntry['result'];
  readonly target?: { readonly type: string; readonly id: string; readonly name: string };
  readonly details?: Record<string, unknown>;
}

type Filter = z.infer<typeof auditFilterSchema>;

const toEntry = (row: Row<'audit_log'>): AuditEntry => ({
  id: row.id,
  at: row.at,
  actorType: row.actor_type,
  actorId: row.actor_id,
  actorName: row.actor_name,
  action: row.action,
  targetType: row.target_type,
  targetId: row.target_id,
  targetName: row.target_name,
  result: row.result,
  ip: row.ip,
  details: JSON.parse(row.details) as Record<string, unknown>,
});

/** Spreadsheets run cells that start with these characters as formulas. */
const csvCell = (value: unknown) => {
  const text = value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

const csvColumns = [
  'id',
  'actorType',
  'actorId',
  'actorName',
  'action',
  'targetType',
  'targetId',
  'targetName',
  'result',
  'ip',
  'details',
] as const;

export class Audit {
  constructor(
    private readonly db: Db,
    private readonly redactor: Redactor,
  ) {}

  /** Pass the transaction of the change itself, so that neither exists without the other. */
  async record(db: Db, event: AuditEvent): Promise<void> {
    await db
      .insertInto('audit_log')
      .values({
        id: newId(),
        at: Date.now(),
        actor_type: event.actor.type,
        actor_id: event.actor.id,
        actor_name: event.actor.name,
        action: event.action,
        target_type: event.target?.type ?? null,
        target_id: event.target?.id ?? null,
        target_name: event.target?.name ?? null,
        result: event.result ?? 'success',
        ip: event.actor.ip,
        details: JSON.stringify(this.redactor.value(event.details ?? {})),
      })
      .execute();
  }

  async list(filter: Filter, limit: number, cursor?: string): Promise<Page<AuditEntry>> {
    let query = this.db.selectFrom('audit_log').selectAll();
    if (cursor !== undefined) query = query.where('id', '<', cursor);
    if (filter.result) query = query.where('result', '=', filter.result);
    if (filter.from !== undefined) query = query.where('at', '>=', filter.from);
    if (filter.to !== undefined) query = query.where('at', '<=', filter.to);
    if (filter.action) {
      const pattern = `${filter.action.replace(/[\\%_]/g, '\\$&')}%`;
      query = query.where(sql<boolean>`action like ${pattern} escape '\\'`);
    }
    if (filter.search) {
      const pattern = `%${filter.search.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
      query = query.where((eb) =>
        eb.or(
          (['actor_name', 'target_name', 'action', 'ip'] as const).map(
            (column) => sql<boolean>`lower(${sql.ref(column)}) like ${pattern} escape '\\'`,
          ),
        ),
      );
    }
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    const items = rows.slice(0, limit).map(toEntry);
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  /** Reads in batches, so that a large log does not fill the memory. */
  async *export(filter: Filter, format: 'csv' | 'json'): AsyncGenerator<string> {
    if (format === 'csv') yield `time,${csvColumns.join(',')}\r\n`;
    else yield '[';
    let cursor: string | undefined;
    let first = true;
    do {
      const page = await this.list(filter, 500, cursor);
      for (const entry of page.items) {
        if (format === 'csv') {
          const cells = csvColumns.map((column) => csvCell(entry[column]));
          yield `${[csvCell(new Date(entry.at).toISOString()), ...cells].join(',')}\r\n`;
        } else {
          yield `${first ? '' : ','}\n${JSON.stringify(entry)}`;
        }
        first = false;
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    if (format === 'json') yield '\n]\n';
  }
}
