# The `query` tool

Every user, owner and members alike, can ask their own Claude free-form questions about their data: the MCP
tools `query` (read-only SQL) and `get_schema`. `get_report` offers fixed reports for the common ones. Like every
tool, they are refused while that user's Claude coach switch is off.

## Why it runs on a copy

The database is shared, and SQL written by Claude cannot be given a user filter. Filtered views don't hold: a
schema-qualified name still reaches the real table, and `sqlite_master` and `pragma_*` describe everything
(spike [#213](https://github.com/dlamagna/climbing-app/issues/213)). So the SQL runs where other users' rows don't
exist.

## How

1. `worker/privateQuery.ts` picks a SQLite-backed Durable Object named after the user id of the request's token.
   Nothing in the tool's arguments can change it.
2. It reads the user's rows of the tables the statement names, through their scoped handle (`worker/scoped.ts`), in
   one D1 batch. The layout comes from the live schema, so a new column needs no second definition.
3. The object (`worker/queryCopy.ts`) creates the tables, inserts the rows, runs the statement and rolls back, in
   one synchronous transaction. The copy is never committed, so it is not in the object's storage or its
   point-in-time recovery, and calls to one object cannot interleave. The object has no D1 binding in use.

Any failure is returned as an error. `query` never falls back to the shared database.

The tables are listed in `QUERY_TABLES`. `users`, `app_feedback`, `_routine_secrets` and other internal tables are
never copied; a test fails when a table with a `user_id` is in neither that list nor `QUERY_EXCLUDED_TABLES`. The
text checks in `worker/mcp.ts` (one read-only statement, no internal names) remain as a second layer.

## Limits

| Limit | Value |
|---|---|
| Queries per user per UTC day | 100 |
| Rows copied per user per UTC day | 20,000 |
| Rows read by the SQL per user per UTC day | 500,000 |
| Result | 500 rows and 256 KB, then `truncated: true` |

The free plan's daily quotas for Durable Objects (100,000 requests, 5 million rows read, 100,000 rows written) are
shared by the whole account. Rows copied are written inside the rolled-back transaction, and are counted here as
written. A query naming one table copies only that table, so it costs less.

**The read limit does not bound a single statement.** Rows read are known only as a statement runs, and an aggregate
does all its reading in one step. A join without a condition over a few hundred rows reads tens of millions of rows in
under a second, so one first query of the day can use up the account's whole read quota. Cloudflare then refuses to
start SQLite Durable Objects until 00:00 UTC: `query` fails for every user. The app and the other tools use D1 and
keep working. No hard bound is known: the storage has no row budget or progress hook, a row cap on the copy does not
cap a join, and CPU time does not track rows read. Judging statements by parsing their SQL is deliberately not done.

What is bounded is repetition. The rest of the day's read budget is charged before a statement runs and replaced by
what it read when it succeeds. One that fails while running, or is stopped by the runtime, keeps the whole charge, so
`query` is over for that user until 00:00 UTC. One that does not compile (an unknown column, a syntax error) is
charged 1,000 rows: the copy runs `EXPLAIN` on each statement first, which compiles it without reading a row. A call
that is still being prepared at 00:00 UTC is refused and can be repeated; one already running is counted on the day it
began.

- The copy has no indexes and no constraints, so a large join is slower than on D1.
- A query whose tables hold more than 20,000 of the user's rows is always refused; it is never silently cut short.
- Ids are kept. Tables without an integer primary key get new `rowid` values.
- `sqlite_master` and `pragma_*` are refused; use `get_schema`.

## What this protects, and what it doesn't

It keeps one user's rows out of another user's Claude, through the connector tools. It does **not** protect against
whoever administers the server and database, who can still read everything deliberately. Tell people that before
they join ([instances.md](instances.md#what-the-owner-can-and-cannot-see)).

## Deploying

The Worker config holds the Durable Object binding and its class migration (`wrangler.jsonc`, and the generated
configs of legacy instances). The first deploy creates the class. Cloudflare does not allow rolling back to a version from
before a Durable Object class change, so fix forward after that deploy.
