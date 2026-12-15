import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

export const instances: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('instance_groups')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('name', 'text', (c) => c.notNull().unique())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .execute();

    // SQLite adds one column at a time.
    const add = (name: string) => db.schema.alterTable(name);
    await add('instances')
      .addColumn('description', 'text', (c) => c.notNull().defaultTo(''))
      .execute();
    await add('instances')
      .addColumn('group_id', 'text', (c) => c.references('instance_groups.id').onDelete('set null'))
      .execute();
    await add('instances').addColumn('maintenance', 'text').execute();
    await add('instances')
      .addColumn('settings', 'text', (c) => c.notNull().defaultTo('{}'))
      .execute();
    await add('instances')
      .addColumn('revision', 'integer', (c) => c.notNull().defaultTo(1))
      .execute();
    await add('instances')
      .addColumn('should_run', 'integer', (c) => c.notNull().defaultTo(0))
      .execute();
    await add('instances')
      .addColumn('password_secret_id', 'text', (c) => c.references('secrets.id'))
      .execute();
    await add('instances')
      .addColumn('proxy_secret_id', 'text', (c) => c.references('secrets.id'))
      .execute();
    await add('instances')
      .addColumn('passwords_at', 'bigint', (c) => c.notNull().defaultTo(0))
      .execute();
    await add('instances').addColumn('deployment_id', 'text').execute();

    await add('hosts')
      .addColumn('port_from', 'integer', (c) => c.notNull().defaultTo(2333))
      .execute();
    await add('hosts')
      .addColumn('port_to', 'integer', (c) => c.notNull().defaultTo(2432))
      .execute();

    await db.schema
      .createTable('instance_tags')
      .addColumn('instance_id', 'text', (c) =>
        c.notNull().references('instances.id').onDelete('cascade'),
      )
      .addColumn('tag', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('instance_tags_key', ['instance_id', 'tag'])
      .execute();

    await db.schema
      .createTable('instance_volumes')
      .addColumn('name', 'text', (c) => c.primaryKey())
      .addColumn('instance_id', 'text', (c) =>
        c.notNull().references('instances.id').onDelete('cascade'),
      )
      .addColumn('path', 'text', (c) => c.notNull())
      .addUniqueConstraint('instance_volumes_path', ['instance_id', 'path'])
      .execute();

    await db.schema
      .createTable('deployments')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('instance_id', 'text', (c) =>
        c.notNull().references('instances.id').onDelete('cascade'),
      )
      // One job makes at most one, also when it is resumed.
      .addColumn('job_id', 'text', (c) => c.notNull().unique())
      .addColumn('state', 'text', (c) => c.notNull())
      .addColumn('container_name', 'text', (c) => c.notNull())
      .addColumn('container_id', 'text')
      .addColumn('release_version', 'text', (c) => c.notNull())
      .addColumn('release_channel', 'text', (c) => c.notNull())
      .addColumn('run', 'text', (c) => c.notNull())
      .addColumn('settings', 'text', (c) => c.notNull())
      .addColumn('verified', 'integer', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .execute();
    await db.schema
      .createIndex('deployments_instance')
      .on('deployments')
      .column('instance_id')
      .execute();

    await db.schema
      .createTable('networks')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('host_id', 'text', (c) => c.notNull().references('hosts.id').onDelete('cascade'))
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('docker_id', 'text')
      .addColumn('subnet', 'text')
      .addColumn('gateway', 'text')
      .addColumn('ipv6', 'integer', (c) => c.notNull())
      .addColumn('outbound_ipv4', 'text')
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addUniqueConstraint('networks_name', ['host_id', 'name'])
      .execute();

    await db.schema
      .createTable('host_addresses')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('host_id', 'text', (c) => c.notNull().references('hosts.id').onDelete('cascade'))
      .addColumn('address', 'text', (c) => c.notNull())
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('note', 'text', (c) => c.notNull())
      .addUniqueConstraint('host_addresses_once', ['host_id', 'address', 'kind'])
      .execute();

    // Overlap with addresses such as 0.0.0.0 is checked in the transaction.
    await db.schema
      .createTable('port_allocations')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('host_id', 'text', (c) => c.notNull().references('hosts.id').onDelete('cascade'))
      .addColumn('instance_id', 'text', (c) => c.references('instances.id').onDelete('cascade'))
      .addColumn('position', 'integer', (c) => c.notNull())
      .addColumn('address', 'text', (c) => c.notNull())
      .addColumn('port', 'integer', (c) => c.notNull())
      .addColumn('protocol', 'text', (c) => c.notNull())
      .addColumn('container_port', 'integer')
      .addColumn('note', 'text', (c) => c.notNull())
      .addUniqueConstraint('port_allocations_once', ['host_id', 'address', 'port', 'protocol'])
      .execute();
    await db.schema
      .createIndex('port_allocations_instance')
      .on('port_allocations')
      .column('instance_id')
      .execute();
  },
};
