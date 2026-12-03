# The 0.8.1 upgrade fixture

`database.sql.gz` is a database as Orbit Web 0.8.1 itself left it: made on the 0.8.1 tree (commit 5045580) by
`node tests/ui/upgrade-fixture.mjs`, which boots that release on PostgreSQL 17 with pgvector (the pinned test image),
seeds two companies through its own engine and dumps the database (`pg_dump --inserts --no-owner --no-privileges
--no-comments`, gzipped). Northwind Trading has a CEO, two departments with their managers and nine employees, a
part handed in waiting for its lead's review and a part waiting for resources; Contoso Labs has a mission handed in and
accepted by its owner. Schema migrations 1-4, three audit chains, 414 rows in 40 tables.

The upgrade test replays it into an empty database, starts the next release on it (its migrations run at start) and
checks that every record is kept and every audit chain still verifies. It holds test credentials only (the harness's
fixed test password, connections whose credential files were never kept).
