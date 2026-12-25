# Architecture

How Climb Log is put together, and where it is heading. For the file-by-file map see
[README → What's where](../README.md#whats-where); for contribution rules see [CONTRIBUTING.md](../CONTRIBUTING.md).

The app is built to run on free tiers only: Cloudflare Workers and D1 for hosting, and a Claude
subscription (no API key) for the coach.

## The big picture

```
 Phone (installed PWA)                      Claude (claude.ai / Claude Code)
 React app + service worker                 custom connector, token in the URL
        |  REST, Bearer APP_TOKEN                  |  MCP over HTTP, MCP_TOKEN
        v                                          v
 +--------------------------------------------------------------+
 |  One Cloudflare Worker (worker/index.ts, Hono)               |
 |    /api/*  ->  REST routes        /mcp, /mcp/:token -> MCP   |
 |    everything else -> static files from dist/                |
 |  Shared modules: validation, writes, load, readiness, coach  |
 +------------------------------+-------------------------------+
                                |
                         Cloudflare D1 (SQLite)
                         schema in migrations/
```

- **Frontend** (`src/`): a React + Vite single-page app, installed to the home screen. Pages are in
  `src/pages/`. It is offline-first: a service worker (`public/sw.js`) caches the app shell so the app and the
  hangboard timer open without signal, and `src/api.ts` keeps its own cached reads and an outbox of writes
  made offline. Each queued write carries an `Idempotency-Key` so a replay after a lost response isn't stored
  twice.
- **Worker** (`worker/`): one Worker serves the REST API for the app and the MCP server for Claude. Only
  `/api/*`, `/mcp*` and `/.well-known/*` reach the Worker; static files are served by the assets binding and
  don't count against the request allowance (`wrangler.jsonc`).
- **Database**: one D1 database, bound as `DB`. Dates are local calendar dates (`YYYY-MM-DD`), timestamps are
  UTC ISO strings.
- **Claude as the coach**: Claude reads and writes the same data through MCP. The MCP server is stateless
  (JSON responses only, no SDK) in `worker/mcp.ts`. Its tool descriptions and server instructions are part
  of the product: they tell Claude how to coach from the data.

## One set of rules for both front doors

The app and Claude must behave the same, so validation and writes live in shared modules, not in route
handlers: `sessions.ts`, `injuries.ts`, `checkins.ts`, `plan.ts`, `benchmarks.ts` and so on, with queries and
the training-load maths in `db.ts` and `load.ts`. Updates are partial (`partial.ts`): a field left out is kept,
so rough one-tap entries never wipe data.

Derived numbers are computed on read, not stored: training load (`duration_min × rpe`, with finger load
weighted by session type and tag), the ratio against the previous four weeks, and readiness
(green/amber/red, `readiness.ts`). `get_overview` is the one call that gathers them for Claude, and the app
shows the same readiness under the check-in.

## Auth

Every user has two bearer tokens (#185). Each one identifies the user, and the request then sees only their rows.

| Token | Used by | Where |
|---|---|---|
| app token | the phone app | `Authorization: Bearer` on `/api/*` |
| connector token | Claude's connector | in the URL (`/mcp/:token`; claude.ai connectors only take a URL) or as a bearer header |

The owner's (user 1) are the Worker secrets `APP_TOKEN` and `MCP_TOKEN` (`.dev.vars` locally). Everyone else's
are stored only as SHA-256 hashes in `users.token_hash` and `users.mcp_token_hash`; user 1 can have stored hashes
too, which work alongside the secrets. `requestUser` in `worker/requestDb.ts` checks the secret in constant time,
then looks the hash up. A missing, unknown, deactivated (`users.active = 0`, user 1 included) or wrong-kind token
gets the same 401, and deactivation takes effect on the next request. An unset secret, or one still holding the
`replace-me` placeholder from the example, matches nothing. There is no rate limit: tokens are long random values
(at least 192 bits), too many to guess, and a free Worker has no shared counter to limit with. There is no login
screen: the owner sends a private setup link, opening it stores the token on the device.

**Roles.** `users.is_owner` marks the one owner (user 1); everyone else is a member (#210). Only the owner gets
`query` and `get_schema`, the issue tools, triage, feedback approval, the issue worker, the routine triggers set
as Worker secrets and the connector URL in the app (it contains `MCP_TOKEN`). On an added instance
(`INSTANCE_ID`) its user 1 owns the data but has no issue tools, triage, approval or issue worker. A member's
feedback is stored in the owner's rows as `waiting_approval`: they see, edit and delete only their own until it
is approved, and the review never sees it before that. Each sender can have 10 items waiting. A member's export
and deletion include their items (`source_instance = 'user:N'`).

**Retiring the owner's secrets.** Generate two new tokens (`openssl rand -hex 24`) and keep them. Store their
hashes (`printf %s "$TOKEN" | sha256sum`) with
`wrangler d1 execute DB --remote --command "UPDATE users SET token_hash = '<hash>', mcp_token_hash = '<hash>' WHERE id = 1"`,
sign in to the app and add the connector with the new tokens, then `wrangler secret delete APP_TOKEN` and
`MCP_TOKEN`. Without the `MCP_TOKEN` secret the app can no longer show the connector URL, so keep your own copy.

## The coach review loop

Beyond answering questions in a conversation, a Claude Code *routine* (on the owner's own subscription)
reviews the data after each session. The Worker only starts it; the review itself runs in Claude and writes
back through MCP.

1. A write succeeds (from the app or MCP). `afterWrite` in `worker/index.ts` hands off to
   `startAfterWrite` (`worker/autoStart.ts`) in `waitUntil`, so the response is never delayed or failed.
2. It works out from the database what is due and fires the routine's API trigger (`worker/routines.ts`). Each
   start is claimed with one `INSERT ... WHERE NOT EXISTS` and recorded in `routine_starts`, so concurrent
   writes can't start it twice.
3. The review calls `record_coach_run`, which can in turn start the optional issue worker.

Everything about the coach is switchable, per user: the coach switch (`coachSwitch.ts`) makes the connector refuse
that user's requests while it is off. See [daily-coach-review.md](daily-coach-review.md) and
[Per-user features](#per-user-features-186).

## Database and migrations

Schema changes are numbered files in `migrations/`, applied by `wrangler d1 migrations apply` before each
deploy. Rules: add new files, never edit merged ones, prefer additive changes. D1 strips SQL comments, so
column documentation for Claude's `get_schema` lives in `worker/schema-docs.ts` (a test checks that every
column has an entry).

Tables fall into two groups, which matters for the multi-user change below:

- **Surrogate keys** (`id INTEGER PRIMARY KEY`): sessions, hang_logs, timer_presets, injuries,
  injury_updates, plan, coach_notes, benchmarks, climber_notes, coach_runs, coach_questions, app_feedback,
  routine_starts.
- **Natural keys**: `checkins` (the date), `profile` (the key), `connector_use` (`id`, always 1) and
  `_routine_secrets` (the routine), now keyed `(user_id, <old key>)` (#181); and the unique `client_id` and
  `topic` indexes, now per user. Two users would otherwise collide on these. `gym_colors` (#157), added later,
  is keyed `(user_id, outdoor, gym_key)`.

## Several people today: one Worker and one database each

Today another person gets their own copy: a separate Worker (`climbing-app-u2`), a separate D1 database
(`climbing-u2`) and separate tokens, created and deployed by `scripts/instances.mjs`. Data can't be mixed
because it is physically apart. The runbook is [instances.md](instances.md).

CI migrates and deploys the owner's Worker, then every database in the account named `climbing-u<number>`. An
instance reaches the owner's database for one thing only, shared app feedback, through a service binding
that exposes four operations (`worker/feedbackBridge.ts`, `sharedFeedback.ts`).

**The limit this runs into.** Free-plan D1 allows about 10 databases per account, so this approach stops at
roughly 9 extra people (fewer if other projects use D1). Worker count (100) and the daily request and row
allowances are shared across the account either way.

## Planned: one shared database, with a `user_id` on every row

This is being built in steps: the database, the scoped handle, per-user tokens and the commands to manage users
are in place; the import of instance databases is not. It is tracked in the epic [#191](https://github.com/dlamagna/climbing-app/issues/191)
and its parts. The goal is to remove the database cap: adding a person should cost no database allowance.

**Design**

- A `users` table holds each user's id, an active flag and hashed app and connector tokens. The owner is user
  1; every existing row becomes theirs through `user_id INTEGER NOT NULL DEFAULT 1`.
- Tables with surrogate keys get a `user_id` column (#180). Tables with natural keys are rebuilt so the key
  becomes `(user_id, <old key>)` (#181), so two people can each have a check-in for the same date.
- A **scoped database handle** wraps `D1Database` and adds the user filter to every query, so the code can't
  forget it (#182). The REST API and the MCP tools are on it and no longer use the raw database (#183, #184); the
  one exception is the owner's `query` tool, below. The handle is `worker/scoped.ts`: `scoped(env.DB, userId)` once per
  request; it rewrites every statement (reads see only the user's rows, writes touch only them, inserts carry
  the user's id, so `DEFAULT 1` is never relied on, #208) and refuses, when preparing, anything it cannot prove scoped (comments, comma joins, tables without `user_id`, REPLACE, ...); a differential test runs every statement the worker prepares against two users. `ScopedDb` has
  a private field, so passing a raw `D1Database` is a compile error (`worker/scoped.typecheck.ts` proves it).
  `worker/scopedGuard.test.ts` fails when a file outside the bootstrap touches `D1Database` or `env.DB`. Tests use `twoUsers()` from `worker/testkit.ts`. The REST API and the shared
  modules take the handle (#183): `worker/requestDb.ts` makes it once per request, for the token's user, and `env.db`
  carries it.
- **Free-form SQL is the owner's only** (#184). Per-request scoped views do not isolate it: a schema-qualified
  name reaches the real table, and `users`, `sqlite_master` and `pragma_*` stay readable (spike #213). So the
  `query` tool (and `get_schema`, which exists to write it) is listed and runs only when the request's user has
  `users.is_owner`; `ownerQuery` in `worker/requestDb.ts` checks it again where the raw database is read. It reads
  every user's rows, the owner's included by `user_id = 1`, and refuses `users`, `pragma_*`, `sqlite_*`,
  `_`-tables and `app_feedback` by name. That filter limits what the owner's Claude sees; it is not what keeps
  members out. Members (and the owner) have `get_report` (`worker/reports.ts`): fixed, parameterised reports run
  through the scoped handle. The issue tools, `resolve_feedback` and feedback triage in the daily review are also
  hidden from members. The REST API decides owner-only features by the same role (`isAppOwner`).
  `worker/mcpTwoUsers.test.ts` tries every MCP tool as a second user.
- A token identifies a user (#185, see [Auth](#auth)).
- Coach switch, routines, connector tracking and feedback are per user (#186, see
  [Per-user features](#per-user-features-186)).
- `scripts/users.mjs` adds, deactivates, rotates, exports and deletes users (#187, runbook in
  [instances.md](instances.md#users-of-the-shared-database)); a new user gets the presets in
  `scripts/default-presets.json` (#212). An import of the existing instance databases as users is still to
  come (#188). Per-instance deploys are then retired, leaving one Worker and one migration run
  per merge (#189).
- Sign-in stays invite links only, permanently: no password, email or self sign-up. Recovery means the owner
  sends a new link, so rotating a user's tokens has to be quick.

### Per-user features (#186)

What was decided for each feature that used to assume one person per deployment. The owner is the one user with
`users.is_owner`; everyone else is a member. `worker/coachTwoUsers.test.ts` covers these with two users.

| Feature | Decision |
|---|---|
| Claude coach switch | Stored per user, off for a new user. While it is off the connector refuses that user's tool calls and prompts (the lists stay, so a connector added early works once it is on) and nothing starts for them. Changed only in the app. |
| Auto start | Acts only on the writing user's data, with their own trigger, and only with their switch on. At most 5 automatic reviews per user in any 24 hours (`MAX_AUTO_REVIEWS_PER_DAY`), one per new session. *Run now* is not counted; a repeat within a minute is refused. A failed start is recorded for that user and affects nobody else. |
| Weekly question | Created per user, on their own app open or review, once a week, only with their switch on and a connector used. There is no scheduled job that loops over users. |
| Routine triggers | A member saves their own review trigger in the app (kept per user, never returned). The Worker secrets and the issue worker are the owner's only. |
| Issue tools (`report_issue`, `list_issues`) | Owner only, not per user: they use the deployment's `GITHUB_TOKEN` and write to a public repo. Members are neither shown them nor told about them. |
| Feedback from members (#147) | Stored as `waiting_approval`. It reaches the review only after the owner approves it, is never readable through `query`, and nothing about the sender goes to GitHub. |
| Connector use and "connect Claude" status | Per user. Only the owner's app can show the connector URL (it holds `MCP_TOKEN`); a member gets theirs with the setup link. |
| Deployed commit and instance id | Shown to every user under Profile & settings (`GET /api/about`): the deployed commit's time, and the opaque id on an added instance. Neither is per user or secret. |

The daily limit counts per user, so one person's use never takes another's. Each user's routine runs on their own
Claude account; the Worker and D1 allowances are shared.

**Trade-offs to know about**

- *Isolation moves from physical to logical.* Today a bug can't leak between people because their data lives
  in different databases. In a shared database it can, so isolation rests on the scoped handle plus two-user
  tests that try to read, change and delete another user's rows, including by guessing ids or `client_id`s
  (#192).
- *The daily allowances are shared by everyone.* On the free plan the account has 100,000 Worker requests,
  5 million D1 rows read and 100,000 rows written a day, plus 500 MB per database. This is already true across
  instances today; what changes is that the 500 MB cap now applies to all users together, and the per-user
  database count is no longer the limit. Things that run per user (auto start, weekly questions) must stay
  bounded as the user count grows.
- *Time Travel restores everyone.* D1 point-in-time restore is per database, so a restore rolls back every
  user at once.
- *Migrations touch real data.* The `user_id` and table-rebuild migrations (parts 1 and 2) are the risky
  steps: take an export or Time Travel bookmark first, and run the migration safety tests (#192).

Until those parts land, everything above this section describes what runs. When the last part (#189) merges,
the "Several people today" section here and [instances.md](instances.md) are rewritten around the shared
database; a self-hosted copy then becomes a deployment with one user.

## Tests and CI

- **Unit and route tests** (`worker/*.test.ts`, `src/*.test.ts`, vitest on Node). SQL runs against in-memory
  SQLite with every migration applied. `worker/testkit.ts` drives the real Worker for REST and `/mcp` tests;
  a route or MCP tool without a test fails a guard.
- **Browser tests** (`e2e/`, Playwright): the built app against a local Worker with its own config and a
  throwaway local database, so they never touch real data or secrets.
- **CI** (`.github/workflows/ci.yml`): `build` (tests with per-file coverage, typecheck, app and demo
  build), `e2e`, and `scan` (gitleaks plus a personal-data check). On `main`, once those pass, `deploy`
  migrates D1 and deploys the Worker, then the instances. Merging to `main` is deploying.
- **The public demo** (`demo/`) runs the same Worker code in the browser on sql.js (SQLite in WebAssembly),
  behind a D1 look-alike (`demo/d1.ts`), with invented sample data. It is deployed to GitHub Pages by its own
  CI job. A new table, route or MCP tool needs a check that it still works (`npm run demo`).
