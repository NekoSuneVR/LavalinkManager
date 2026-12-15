# 3. SQLite by default, PostgreSQL optional, through Kysely

**Why:** Most installations are small and should not need a database server. Larger ones may want PostgreSQL.

**Decision:** Use Kysely, a typed query builder, for both. Migrations are written once, with separate code only where the databases differ. CI will run the same tests on both.

**Cost:** We can use only features both databases support, unless a query has two versions.

**Rejected:** Drizzle, because its table definitions are separate for each database. Prisma, because it adds more weight than small hosts need.
