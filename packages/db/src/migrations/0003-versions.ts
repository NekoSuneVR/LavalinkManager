import { type Kysely, sql } from 'kysely';
import type { Migration } from 'kysely/migration';

export const versions: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('distributions')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('name', 'text', (c) => c.notNull().unique())
      .addColumn('repository', 'text')
      .addColumn('image', 'text')
      .addColumn('nightly_tag', 'text')
      .addColumn('follows_lavalink', 'integer', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .execute();

    await db.schema
      .createTable('platforms')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('name', 'text', (c) => c.notNull().unique())
      .addColumn('required_plugins', 'text', (c) => c.notNull())
      .addColumn('websocket_paths', 'text', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .execute();

    // Without a foreign key, because built-in distributions are not in the database.
    await db.schema
      .createTable('distribution_checks')
      .addColumn('distribution_id', 'text', (c) => c.primaryKey())
      .addColumn('state', 'text', (c) => c.notNull())
      .addColumn('etag', 'text')
      .addColumn('checked_at', 'bigint', (c) => c.notNull())
      .addColumn('succeeded_at', 'bigint')
      .addColumn('error', 'text')
      .addColumn('retry_at', 'bigint')
      .execute();

    await db.schema
      .createTable('releases')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('distribution_id', 'text', (c) => c.notNull())
      .addColumn('version', 'text', (c) => c.notNull())
      .addColumn('tag', 'text', (c) => c.notNull())
      .addColumn('channel', 'text', (c) => c.notNull())
      .addColumn('published_at', 'bigint')
      .addColumn('notes', 'text', (c) => c.notNull())
      .addColumn('url', 'text')
      .addColumn('withdrawn', 'integer', (c) => c.notNull())
      .addColumn('images_checked_at', 'bigint')
      .addColumn('found_at', 'bigint', (c) => c.notNull())
      .addUniqueConstraint('releases_version', ['distribution_id', 'version'])
      .execute();

    await db.schema
      .createTable('release_images')
      .addColumn('release_id', 'text', (c) =>
        c.notNull().references('releases.id').onDelete('cascade'),
      )
      .addColumn('variant', 'text', (c) => c.notNull())
      .addColumn('tag', 'text', (c) => c.notNull())
      .addColumn('digest', 'text', (c) => c.notNull())
      .addColumn('architectures', 'text', (c) => c.notNull())
      .addColumn('java', 'integer')
      .addColumn('built_at', 'bigint')
      .addPrimaryKeyConstraint('release_images_key', ['release_id', 'variant'])
      .execute();

    await db.schema
      .createTable('artifacts')
      .addColumn('sha256', 'text', (c) => c.primaryKey())
      .addColumn('size', 'bigint', (c) => c.notNull())
      .addColumn('java', 'integer')
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .execute();

    await db.schema
      .createTable('release_files')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('release_id', 'text', (c) =>
        c.notNull().references('releases.id').onDelete('cascade'),
      )
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('size', 'bigint', (c) => c.notNull())
      .addColumn('sha256', 'text')
      .addColumn('url', 'text')
      .addColumn('artifact_sha256', 'text', (c) => c.references('artifacts.sha256'))
      .addUniqueConstraint('release_files_name', ['release_id', 'name'])
      .execute();

    await db.schema
      .createTable('instances')
      .addColumn('id', 'text', (c) => c.primaryKey())
      // A host with instances has to be emptied before it can be forgotten.
      .addColumn('host_id', 'text', (c) => c.notNull().references('hosts.id'))
      .addColumn('name', 'text', (c) => c.notNull().unique())
      .addColumn('distribution_id', 'text', (c) => c.notNull())
      .addColumn('variant', 'text')
      .addColumn('channel', 'text')
      .addColumn('pinned_version', 'text')
      .addColumn('pinned_digest', 'text')
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addCheckConstraint(
        'instances_one_version_choice',
        sql`(channel is null) <> (pinned_version is null)`,
      )
      .execute();

    await db.schema
      .createTable('instance_platforms')
      .addColumn('instance_id', 'text', (c) =>
        c.notNull().references('instances.id').onDelete('cascade'),
      )
      .addColumn('platform_id', 'text', (c) => c.notNull())
      .addColumn('position', 'integer', (c) => c.notNull())
      .addPrimaryKeyConstraint('instance_platforms_key', ['instance_id', 'platform_id'])
      .execute();
  },
};
