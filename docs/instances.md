# Adding another person (instances)

You can give someone else their own copy of the app in your Cloudflare account. Each **instance** is a
separate Worker (`climbing-app-u2`) with a separate D1 database (`climbing-u2`) and separate tokens, so
data is never mixed. Your own deployment is not touched.

Instances are named by opaque ids: `u2`, `u3`, and so on. Never use a person's name, and never commit or
post an instance's URL.

An instance has no GitHub token and no routine secrets, so it starts no issue triage or issue worker, and no
coach review until its user saves a routine trigger in the app (Coach tab, *Automatic reviews*). The issue worker
is never offered on an instance.

As the account owner you can read every instance's database. Tell the person this before they start
logging.

## Before you start

- Your own copy is deployed with wrangler (README, *Option B*) and `npm ci` has run.
- You are logged in (`npx wrangler login`). Check that no `CLOUDFLARE_API_TOKEN` for another account is set
  in your shell: it takes priority over the login. If it is set, put `env -u CLOUDFLARE_API_TOKEN` in front
  of the commands below. With more than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID`.
- You are on an up-to-date `main`: the command deploys the code you have checked out.

## Set up a new person

1. **First**, add their identifying details (name, email, city, gym, and anything else that would point to
   them) to the `PERSONAL_DENYLIST` repo secret, one phrase per line, before anything else is committed.
   `gh secret set PERSONAL_DENYLIST` **replaces** the whole list and GitHub never shows the old value, so
   keep the list in a password manager, add the new lines there and upload all of it:

   ```sh
   gh secret set PERSONAL_DENYLIST < /path/outside/the/repo/denylist.txt
   ```

2. Pick the next free id and run:

   ```sh
   npm run instance:new -- u2
   ```

   It builds the app, creates the database, applies the migrations, deploys the Worker, uploads two new
   random tokens and prints a **setup link** and a **Claude connector URL**. Both contain a token.

3. Send the two links to the person privately.
   - On an iPhone: open the setup link in Safari, then Share → *Add to Home Screen*.
   - On Android: open the setup link in Chrome, then browser menu → *Add to Home screen* or *Install app*.
   - If the installed app still asks for a token, paste the part after `#setup=`.
   - Only if they want a coach: in the app, switch **Claude coach** on (More → Profile & settings). It is off
     on a new copy, and the connector refuses every request while it is off. Then, in Claude: Settings →
     Connectors → *Add custom connector*, with the connector URL.

If a step fails, fix the cause and run `npm run instance:new -- u2 --resume`. It keeps the database and the
tokens and repeats the remaining steps. Without `--resume`, the command refuses an id that already has a
database or a token file.

## Users of the shared database

The other way to add someone: a user in your own deployment's database, with their own two tokens
([architecture.md](architecture.md#auth)). No new Worker or database. Instances keep working until they are
retired (#189); don't give one person both.

Tell the person that as the account owner you can read everything they log (their own Claude and yours see only
their own rows, [query.md](query.md)), and add their identifying details to
the `PERSONAL_DENYLIST` secret first (step 1 of [Set up a new person](#set-up-a-new-person)). Deploy your own
copy before adding anyone, so the database is migrated and the code is up to date.

The commands need `npx wrangler login` (see [Before you start](#before-you-start)) and use the database in
`wrangler.jsonc`. They refuse to run in CI.

```sh
node scripts/users.mjs add --url https://<your-app-address>   # or set CLIMBING_URL
node scripts/users.mjs list
node scripts/users.mjs deactivate 2                           # their tokens are refused from the next request
node scripts/users.mjs reactivate 2
node scripts/users.mjs rotate 2 --url https://<your-app-address>
node scripts/users.mjs export 2                               # JSON; --format sql for INSERT statements
node scripts/users.mjs delete 2                               # exports, then asks you to type the id
```

- `add` creates a member with the default timer presets and prints their **setup link** and **connector URL**.
  Both contain a token and are shown only this once: only hashes are stored, and nothing is written to disk.
- `rotate` is how someone recovers from a lost phone or a reinstall: new links, and the old tokens stop working.
- `export` and `delete` include the feedback the person sent, which is stored with yours. Exports go to
  `.users/exports/` (git-ignored, readable only by you) and leave out saved routine triggers. The SQL format
  holds the rows only, not the `users` row.
- `delete` removes every row of theirs. An empty, unusable `users` row stays, so their id is never given to
  someone else. A script can pass `--confirm 2` instead of typing. `deactivate` first if they might still be
  logging: anything written after the export is deleted too.
- The owner (user 1) can't be deactivated, rotated or deleted. To change your own tokens, see
  [architecture.md](architecture.md#auth).
- `--local` runs a command against the local development database.

## Files on your machine

Everything about instances is in `.instances/`, which git ignores:

| File | Contents |
|---|---|
| `u2.tokens` | `APP_TOKEN`, `MCP_TOKEN` and the URL, readable only by you |
| `u2.wrangler.json` | generated from `wrangler.jsonc` on every run; don't edit it |
| `exports/` | database exports: the person's training data |

The tokens exist only there and as Cloudflare secrets, so copy them to a password manager.

## Updates

Nothing to do. With the CI deploy set up (README, *Option B*), each merge to `main` migrates and deploys
your copy and then every instance. CI finds the instances by listing the account's D1 databases named
`climbing-u<number>`, using the Cloudflare secrets it already has; there is no list to maintain. A failed
instance is named in the job log by its id and does not stop the others. The log shows no wrangler output
(it is public), so to see the cause run it yourself:

```sh
npm run instance:deploy -- u2     # or --all
```

This is not a dry run: it builds the code you have checked out, applies its migrations to the instance and
deploys it. Run it only on an up-to-date `main` with no local changes.

Without the CI deploy, run `npm run instance:deploy -- --all` after updating.

The instance step runs only after your own migration and deploy succeeded.

## Lost tokens

A new token cannot be read back from Cloudflare, so generate one, keep it, and upload it:

```sh
openssl rand -hex 24                                          # copy it to your password manager
npx wrangler secret put APP_TOKEN --name climbing-app-u2      # paste it (or MCP_TOKEN)
```

Then update `.instances/u2.tokens` to match, and send the person the new link.

## Export and remove

The person can export their own data in the app (More → Profile & settings → *Export my data*). You can
download the database as SQL:

```sh
npm run instance:export -- u2
```

To remove an instance:

```sh
npm run instance:remove -- u2
```

It exports the database to `.instances/exports/` first, then asks you to type the id before it deletes that
instance's feedback from your own database (see [Shared feedback](#shared-feedback)), the Worker and the database. If the export fails, nothing is deleted. In a script, pass `--confirm u2` instead
of typing. Give the person their export if they want it, then delete your copy.

These exports are whole-database SQL dumps, so they include the saved routine trigger (table `_routine_secrets`),
which the in-app export leaves out. If you keep a dump, treat it as holding a secret: delete it when done, and
have the person generate a new token for their routine's API trigger (which invalidates the old one) if a dump
may have been shared or kept.

To restore an export into a new database, see Cloudflare's
[D1 import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/) page.

## Moving a person into the shared database

[shared-database-cutover.md](shared-database-cutover.md) has the steps. It keeps the instance and its database:
don't run `instance:remove` for someone you have moved, as it also deletes the feedback they sent from your database.

## Free-tier limits, shared by all instances

On the Workers Free plan these limits belong to the **account**, so your copy and every instance draw on the
same ones. The figures can change; check
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

| Limit (free plan) | Shared by |
|---|---|
| 10 D1 databases: your copy plus at most 9 instances, fewer if other projects use D1 | the account |
| 100 Workers | the account |
| 100,000 Worker requests a day (static files don't count) | all Workers |
| 5 million D1 rows read and 100,000 rows written a day | all databases |
| 5 GB of D1 storage in total, 500 MB per database | the account / each database |

When a daily limit is used up, requests fail for everyone until it resets at 00:00 UTC. D1 Time Travel
(README, *Export and backup*) works per database: `npx wrangler d1 time-travel info climbing-u2`.

## Shared feedback

An added instance has no feedback of its own: its feedback page reads and writes the owner's database through a
Cloudflare service binding (`FEEDBACK`, to the owner's Worker entrypoint `FeedbackBridge`). The binding exposes
four operations (list, add, edit, remove) and nothing else. Which instance an item comes from is the binding's
`props` in the generated config, never something the app sends. Items from added instances are stored as
`waiting_approval` and ignored by the owner's review until approved. Deploy the owner's Worker before the
instances: a binding to an entrypoint that isn't deployed yet is refused.

Feedback sent from an added instance is kept in your database, not theirs, so `instance:export` and the
instance's own export do not include it. `instance:remove` deletes it from your database, so that a later
instance with the same id starts clean. Feedback saved on an added instance before this change stays in that
instance's database and is no longer shown in its app (it is still in its export).
