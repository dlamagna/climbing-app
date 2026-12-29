# Adding and managing users

One deployment (one Worker, one D1 database) serves any number of users. Each user has their own two tokens,
and sees only their own data through the app, the API and their Claude connector
([architecture.md](architecture.md#auth)). Adding someone needs no new Worker, database or secret.

**A self-hosted copy that only you use needs none of this.** You are user 1, the owner, and the `APP_TOKEN` and
`MCP_TOKEN` secrets are your tokens.

Before per-user accounts, each extra person got a deployment of their own. That still works until it is removed
([#189](https://github.com/dlamagna/climbing-app/issues/189)) and is described under
[Legacy: one deployment per person](#legacy-one-deployment-per-person-instances). Don't use it for new people, and
don't give one person both.

## Users of the shared database

### Before you add someone

1. **Tell them what you can see.** As the administrator you can read everything they log
   ([details](#what-the-owner-can-and-cannot-see)). Say this before they start.
2. Add their identifying details (name, email, city, gym, and anything else that would point to them) to the
   `PERSONAL_DENYLIST` repo secret, one phrase per line, before anything else is committed.
   `gh secret set PERSONAL_DENYLIST` **replaces** the whole list and GitHub never shows the old value, so keep
   the list in a password manager, add the new lines there and upload all of it:

   ```sh
   gh secret set PERSONAL_DENYLIST < /path/outside/the/repo/denylist.txt
   ```

3. Make sure your deployment is up to date, so the database is migrated. Run the commands from an up-to-date
   checkout of what is deployed, after `npm ci`.

### Signing in to Cloudflare

The commands run `wrangler d1 execute` on the `DB` database in `wrangler.jsonc`, so run `npx wrangler login`
first. A `CLOUDFLARE_API_TOKEN` in your shell takes priority over that login. If it belongs to another account or
project, unset it for the command:

```sh
env -u CLOUDFLARE_API_TOKEN node scripts/users.mjs list
```

With more than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID` as well. The commands refuse to run in CI
(when `CI` or `GITHUB_ACTIONS` is set), because its logs are public.

### Commands

`<id>` is the number shown by `list`.

| Command | What it does |
|---|---|
| `node scripts/users.mjs add --url https://<your-app-address>` | Creates a member with the default timer presets and prints their setup link and connector URL |
| `node scripts/users.mjs list` | Id, role (`owner`, `member`), state (`active`, `deactivated`, `deleted`) and date added |
| `node scripts/users.mjs deactivate <id>` | Refuses their tokens from the next request. Keeps their data |
| `node scripts/users.mjs reactivate <id>` | Undoes `deactivate` |
| `node scripts/users.mjs rotate <id> --url https://<your-app-address>` | New setup link and connector URL; the old tokens stop working |
| `node scripts/users.mjs export <id>` | Writes their rows to `.users/exports/` as JSON; `--format sql` for `INSERT` statements |
| `node scripts/users.mjs delete <id>` | Exports them as JSON, asks you to type the id, then removes every row of theirs |

- `--url` is only for `add` and `rotate`. It must be `https://` (`http://localhost` is allowed for development),
  and can come from the `CLIMBING_URL` environment variable instead.
- **Links are shown once.** Both contain a token. Only hashes are stored and nothing is written to disk, so if you
  lose them, `rotate`. Send them privately and never paste them anywhere public.
- `export` and `delete` include the feedback the person sent, which is stored with yours. Export files are
  git-ignored, readable only by you, and leave out saved routine triggers. The SQL format holds the rows only,
  not the `users` row.
- `delete` can't be undone by these commands. A script can pass `--confirm <id>` instead of typing; without a
  terminal and without `--confirm`, nothing is deleted. `deactivate` first if they might still be logging:
  anything written between the export and the deletion is lost. An empty, unusable `users` row stays, so the id is
  never given to someone else. The data stays in the export file (delete it when you no longer need it) and in
  D1 Time Travel until it ages out.
- The owner (user 1) can't be deactivated, reactivated, rotated or deleted (`export 1` works). To change your own
  tokens, see [Lost phone](#lost-phone).
- `--local` runs any command against the local development database instead of the deployed one (run
  `npm run db:migrate:local` first; use `--url http://localhost:8787` with `npm run serve`). No Cloudflare login
  is needed.

### What the new person does

You send them the **setup link** and the **connector URL** that `add` printed. They then:

1. **Open the setup link** on their own phone (Safari on iPhone, Chrome on Android). The app signs in and removes
   the token from the address. A new account shows two short welcome steps, both skippable.
2. **Add it to the home screen.** iPhone: Share → *Add to Home Screen*. Android: browser menu → *Add to Home
   screen* or *Install app*. If the installed app asks them to sign in, they paste the sign-in code (a button in
   the welcome steps and under More → Profile & settings copies it) or the setup link.

That is all that logging needs. The coach is optional, off for a new user, and runs on their own Claude account:

3. **Switch Claude coach on:** More → Profile & settings → *Claude coach*. While it is off, their connector
   refuses every tool and prompt.
4. **Add the Claude connector** by hand: on claude.ai, Customize → Connectors → *Add custom connector*, name
   *Climb Log*, and the connector URL you sent. The app can't show a member their URL (only its hash is stored),
   so there is no *Add a coach* button for them, and the steps on the Coach tab say to add it by hand. A free
   Claude account allows one custom connector.
5. **Run a first review:** copy the prompt from the Coach tab into a new Claude chat with the connector switched
   on. The full Coach tab appears once Claude has used the connector.
6. **Optional, automatic reviews** (needs a Claude plan with Claude Code routines): Coach → *Automatic reviews*.
   They create a routine with the Climb Log connector and the prompt shown there, add an **API** trigger, paste
   its URL and token into the form, save and press the test button. Logging a session then starts a review
   ([daily-coach-review.md](daily-coach-review.md)).

### Lost phone

For a member, run `rotate <id>` and send them the new links. The lost phone's sign-in and the old connector URL
stop working on the next request. They then open the new setup link, add it to the home screen, and in Claude
remove the old connector and add the new one (also on their routine, if they have one). Their data and settings,
including a saved routine trigger, are unchanged. Writes that were still waiting to sync on the lost phone are
gone. Rotating also fixes a reinstall or a leaked link. If you only need to block access for now, `deactivate`.

For yourself (the owner), replace the secrets with new random values and keep them
(`openssl rand -hex 24`), then open the new setup link (`https://<your-app-address>/#setup=<APP_TOKEN>`) and
replace the connector:

```sh
npx wrangler secret put APP_TOKEN
npx wrangler secret put MCP_TOKEN
```

If you gave user 1 stored token hashes ([architecture.md](architecture.md#auth)), those keep working alongside the
secrets: update them too.

### Owner and members

| | Owner (user 1) | Member |
|---|---|---|
| Logging, timer, plan, injuries, benchmarks, load, own data export | yes | yes |
| Claude coach switch, connector, daily review, own routine trigger | yes | yes |
| `query`, `get_schema`, `get_report` on their own data | yes | yes |
| Connector URL shown in the app | yes | no, sent with the setup link |
| Routine triggers as Worker secrets, and the issue worker | yes | no |
| Issue tools (`report_issue`, `list_issues`) and feedback triage in the review | yes | no |
| App feedback | filed by their review | waits for the owner's approval; at most 10 waiting. They see only their own, and can edit or delete an item only while it waits |

### What the owner can and cannot see

- **Not through the app or Claude.** The owner's app, API, connector tools and `query` show only the owner's own
  rows, the same as for any user.
- **Except feedback.** What a member types under More → App feedback appears in the owner's app (marked
  `Member <id>`). Once approved, the owner's review reads it and may file a GitHub issue about it in general terms;
  that repository is public.
- **The administrator can read everything.** Whoever controls the Cloudflare account and the code can read the
  database directly: sessions, check-ins, injuries, profile, notes, plans, and saved routine trigger tokens.
  `users.mjs export` does it for one user. **Tell people this before they join.** The app also says it under
  More → Profile & settings. It cannot be prevented by the code; it is what hosting someone's data means.

### Limits everyone shares

On the Workers Free plan these belong to the **account**, and all users draw on them. The figures can change;
check [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

| Limit (free plan) | Shared by |
|---|---|
| 100,000 Worker requests a day (static files don't count) | all users and Workers |
| D1: 5 million rows read and 100,000 rows written a day | all users and databases |
| D1: 500 MB per database, 5 GB in total | all users / the account |
| Durable Objects (the `query` tool): 100,000 requests, 5 million rows read, 100,000 rows written a day | all users |

When a daily limit is used up, the requests that need it fail for everyone until 00:00 UTC.

Per user and UTC day, `query` allows 100 queries, 20,000 rows copied and 500,000 rows read
([query.md](query.md#limits)). One very large join can still use up the account's Durable Object read quota by
itself, which stops `query` for everyone until it resets. Automatic reviews are limited to 5 per user in any
24 hours; each runs on that user's Claude account.

### Restoring the database

D1 Time Travel (README, [Export and backup](../README.md#export-and-backup)) restores the **whole database**:
every user goes back to that moment, and what anyone logged after it is lost. Tell them, and export first if in
doubt (`users.mjs export <id>` for each). User accounts are restored too:

- tokens replaced since then are valid again (including a lost phone's), and the new ones stop working
- users added since then are gone; users deactivated or deleted since then are back

So after a restore, run `list` and repeat any `add`, `rotate`, `deactivate` and `delete` done after that moment.

## Legacy: one deployment per person (instances)

> **The old way, kept while the code exists ([#189](https://github.com/dlamagna/climbing-app/issues/189) removes
> it).** For new people, [add a user](#users-of-the-shared-database) instead. To move someone over, see
> [shared-database-cutover.md](shared-database-cutover.md).

Each **instance** is a separate Worker (`climbing-app-u2`) with a separate D1 database (`climbing-u2`) and
separate tokens. Instances are named by opaque ids: `u2`, `u3`, and so on. Never use a person's name, and never
commit or post an instance's URL.

An instance has no GitHub token and no routine secrets, so it starts no issue triage or issue worker, and no
coach review until its user saves a routine trigger in the app. As the account owner you can read every
instance's database.

### Set up an instance

You need your own copy deployed with wrangler (README, *Option B*), `npm ci`, an up-to-date `main` (the command
deploys the code you have checked out) and the [Cloudflare login](#signing-in-to-cloudflare) above; `env -u
CLOUDFLARE_API_TOKEN` goes in front of these commands too. Do the first two steps of
[Before you add someone](#before-you-add-someone), then:

```sh
npm run instance:new -- u2
```

It builds the app, creates the database, applies the migrations, deploys the Worker, uploads two new random
tokens and prints a **setup link** and a **Claude connector URL**. The person uses them as
[above](#what-the-new-person-does).

If a step fails, fix the cause and run `npm run instance:new -- u2 --resume`. It keeps the database and the
tokens and repeats the remaining steps. Without `--resume`, the command refuses an id that already has a database
or a token file.

### Files on your machine

Everything about instances is in `.instances/`, which git ignores:

| File | Contents |
|---|---|
| `u2.tokens` | `APP_TOKEN`, `MCP_TOKEN` and the URL, readable only by you |
| `u2.wrangler.json` | generated from `wrangler.jsonc` on every run; don't edit it |
| `exports/` | database exports: the person's training data |

The tokens exist only there and as Cloudflare secrets, so copy them to a password manager.

### Updates

With the CI deploy set up (README, *Option B*), each merge to `main` migrates and deploys your copy and then
every instance. CI finds the instances by listing the account's D1 databases named `climbing-u<number>`; there is
no list to maintain. The instance step runs only after your own migration and deploy succeeded. A failed instance
is named in the job log by its id and does not stop the others. The log shows no wrangler output (it is public),
so to see the cause run it yourself:

```sh
npm run instance:deploy -- u2     # or --all
```

This is not a dry run: it builds the code you have checked out, applies its migrations to the instance and
deploys it. Run it only on an up-to-date `main` with no local changes. Without the CI deploy, run
`npm run instance:deploy -- --all` after updating.

### Lost tokens

A token cannot be read back from Cloudflare, so generate one, keep it, and upload it:

```sh
openssl rand -hex 24                                          # copy it to your password manager
npx wrangler secret put APP_TOKEN --name climbing-app-u2      # paste it (or MCP_TOKEN)
```

Then update `.instances/u2.tokens` to match, and send the person the new link.

### Export and remove

The person can export their own data in the app (More → Profile & settings → *Export my data*). You can download
the database as SQL:

```sh
npm run instance:export -- u2
```

To remove an instance:

```sh
npm run instance:remove -- u2
```

It exports the database to `.instances/exports/` first, then asks you to type the id before it deletes that
instance's feedback from your own database (see [Shared feedback](#shared-feedback)), the Worker and the
database. If the export fails, nothing is deleted. In a script, pass `--confirm u2` instead of typing. Give the
person their export if they want it, then delete your copy. Don't remove an instance whose user you have moved
into the shared database: it also deletes the feedback they sent.

These exports are whole-database SQL dumps, so they include the saved routine trigger (table `_routine_secrets`),
which the in-app export leaves out. If you keep a dump, treat it as holding a secret: delete it when done, and
have the person generate a new token for their routine's API trigger (which invalidates the old one) if a dump
may have been shared or kept.

To restore an export into a new database, see Cloudflare's
[D1 import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/) page.

### Limits

Instances draw on the same [account limits](#limits-everyone-shares). The free plan also allows 10 D1 databases
and 100 Workers per account: your copy plus at most 9 instances, fewer if other projects use D1. Time Travel
works per database: `npx wrangler d1 time-travel info climbing-u2`.

### Shared feedback

An instance has no feedback of its own: its feedback page reads and writes the owner's database through a
Cloudflare service binding (`FEEDBACK`, to the owner's Worker entrypoint `FeedbackBridge`). The binding exposes
four operations (list, add, edit, remove) and nothing else. Which instance an item comes from is the binding's
`props` in the generated config, never something the app sends. Items from instances are stored as
`waiting_approval` and ignored by the owner's review until approved. Deploy the owner's Worker before the
instances: a binding to an entrypoint that isn't deployed yet is refused.

Feedback sent from an instance is kept in your database, not theirs, so `instance:export` and the instance's own
export do not include it. `instance:remove` deletes it from your database, so that a later instance with the same
id starts clean. Feedback saved on an instance before this change stays in that instance's database and is no
longer shown in its app (it is still in its export).
