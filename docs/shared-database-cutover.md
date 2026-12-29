# Moving a person from their instance into the shared database

Only for a deployment that still has [legacy instances](instances.md#legacy-one-deployment-per-person-instances);
someone new is just [added as a user](instances.md#users-of-the-shared-database). For someone who has their own
instance, `scripts/import-instance.mjs` turns an export of it into one SQL file that adds them to the shared
database as a new user. The script only reads and writes files on your machine; every `wrangler` command below is
yours to run.

The exports, the import file and the printed counts are **their training data**. Keep them in `.instances/`
(git ignores it) and never paste any of them into an issue, pull request or chat.

Never delete an instance or its database as part of this. In particular, don't run `instance:remove`: it also
deletes the feedback they sent, which is kept in your database.

## Not before

Don't start until these are done:

- **Per-user tokens (#185) and the user commands (#187)** are deployed. The import creates the user without
  tokens, so they cannot sign in until `rotate` in step 7.
- **Per-user coach switch, routines and connector tracking (#186)** are deployed.

Feedback they already sent from their instance needs nothing done first (#209): it stays on your account, marked as
coming from `u2`, and is not migrated. Known limit: `users.mjs export` and `delete` of the imported user do not
include it. The table `_imports` records which instance became which user.

## What is imported

| | |
|---|---|
| Every table with a `user_id` | all rows, under the new user, with new ids; links between rows follow |
| Links to rows deleted since | emptied |
| `client_id`s, dates, times, timer presets | unchanged; only theirs, nothing is merged with another user's |
| Profile, including the timezone | unchanged |
| Claude coach switch | kept as it is, and saved explicitly. `--coach on` or `--coach off` decides it instead (pass the same to `verify`) |
| Their user | active, not the owner, no tokens yet |
| Feedback not handled yet | marked as waiting for approval, so no Claude run reads it |
| Routine trigger (`_routine_secrets`) | **not** imported: they enter it again |

Feedback they sent from the instance to *your* database is not part of their export: it stays on your account with
its `u2` marker (#209). The shared app lists a member's feedback from your rows under their user, so neither that nor
the feedback imported under their own user shows up in their app.

The import runs as one transaction and checks itself at the end: row counts per table, summed training load,
links, that only the new user's rows were added, and that there is still exactly one owner. If a check fails,
nothing is changed. A second import of the same instance is refused (table `_imports`).

## Steps, per person

Run everything from an up-to-date `main` that is also what is deployed. `u2` stands for their instance id. If
your shell has a `CLOUDFLARE_API_TOKEN` for another account, prefix the `wrangler` and `npm` commands with
`env -u CLOUDFLARE_API_TOKEN`. Start with:

```sh
umask 077
export WRANGLER_WRITE_LOGS=false   # wrangler's log file would keep another copy of their data
mkdir -p .instances/exports
```

A Time Travel restore of the shared database rolls back **every** user, so note a bookmark before each step that
writes, and do the whole move at a quiet time.

### 1. Stop new entries, then empty the old app's queue

1. Ask them to stop logging, to pause any scheduled coach review, and not to use the Claude connector.
2. Ask them to open the **old** app once with a connection, on every device they logged from, and wait until the
   "unsynced" badge at the top is gone. Writes made offline exist only in that browser; they cannot be moved later.
3. Then make the instance read-only, by replacing both its tokens with values nobody has:

   ```sh
   openssl rand -hex 24 | npx wrangler secret put APP_TOKEN --name climbing-app-u2
   openssl rand -hex 24 | npx wrangler secret put MCP_TOKEN --name climbing-app-u2
   ```

   To undo, put the values from `.instances/u2.tokens` back the same way. Do this only after step 2: an app that
   is locked out cannot send its queue.

### 2. Take fresh exports and bookmarks

```sh
npx wrangler d1 time-travel info climbing-u2
npx wrangler d1 time-travel info climbing
npm run instance:export -- u2          # prints the file name: <instance.sql> below
npx wrangler d1 export DB --remote --output .instances/exports/shared-before.sql
npx wrangler d1 export DB --remote --no-data --output .instances/exports/shared-schema.sql
npx wrangler d1 export DB --remote --no-schema --output .instances/exports/shared-data.sql
```

### 3. Build the import file

```sh
node scripts/import-instance.mjs plan --instance u2 --export <instance.sql> \
  --shared .instances/exports/shared-before.sql --out .instances/import-u2.sql
```

It tries the import on an in-memory copy first, and writes the file only if that passes. It prints the rows per
table, the summed training load and a checksum. Nothing has been applied yet.

### 4. Rehearse on a scratch copy

A local D1 database, which creates nothing in your Cloudflare account. A full export cannot be executed back
into an empty database, which is why the copy is restored from the schema and the data separately. Use a new
directory for every rehearsal.

```sh
mkdir -p .instances/rehearsal-u2 && cd .instances/rehearsal-u2
echo '{"name":"rehearsal","compatibility_date":"2026-09-01","d1_databases":[{"binding":"DB","database_name":"rehearsal","database_id":"00000000-0000-0000-0000-000000000000"}]}' > wrangler.json
npx wrangler d1 execute DB --local --config wrangler.json --file ../exports/shared-schema.sql
npx wrangler d1 execute DB --local --config wrangler.json --file ../exports/shared-data.sql
npx wrangler d1 execute DB --local --config wrangler.json --file ../import-u2.sql
npx wrangler d1 export DB --local --config wrangler.json --output ../exports/rehearsal-after.sql
cd ../..
node scripts/import-instance.mjs verify --instance u2 --export <instance.sql> \
  --shared .instances/exports/rehearsal-after.sql --before .instances/exports/shared-before.sql
```

It must end with `Verified`, with the same counts, load and checksum as step 3.

**Before the first real import**, also rehearse once on a scratch database in Cloudflare (it counts towards your
database allowance), because a remote import takes another path than a local one, and nothing else here shows that
a remote file that fails is rolled back:

```sh
mkdir -p .instances/rehearsal-remote && cd .instances/rehearsal-remote
npx wrangler d1 create climbing-rehearsal --update-config=false
```

Write a `wrangler.json` there like the one above, with that name and the printed id. Restore the copy with the
schema and data commands above, using `--remote`. Then run a copy of the import file whose last check fails, and
compare an export from before with one from after:

```sh
awk '/^DROP TABLE _import_offsets;$/ { print "INSERT INTO _import_checks (ok) VALUES (0);" } { print }' \
  ../import-u2.sql > ../import-u2-broken.sql
npx wrangler d1 export DB --remote --config wrangler.json --output ../exports/scratch-before.sql
npx wrangler d1 execute DB --remote --config wrangler.json --file ../import-u2-broken.sql    # must fail
npx wrangler d1 export DB --remote --config wrangler.json --output ../exports/scratch-unchanged.sql
diff ../exports/scratch-before.sql ../exports/scratch-unchanged.sql && echo unchanged
```

Unless it prints `unchanged`, stop: don't import into the shared database. Otherwise run the good import file,
export, and run `verify` with `--before .instances/exports/shared-before.sql` as above. Run the good file a second
time: it must fail, and a new export must still pass `verify`.

### 5. Import

Note the shared database's bookmark again, then:

```sh
npx wrangler d1 time-travel info climbing
npx wrangler d1 execute DB --remote --file .instances/import-u2.sql
```

The database is unavailable to everyone while the file runs. If it fails, don't assume nothing changed: export
again and build a new import file from that export.

```sh
npx wrangler d1 export DB --remote --output .instances/exports/shared-failed.sql
node scripts/import-instance.mjs plan --instance u2 --export <instance.sql> \
  --shared .instances/exports/shared-failed.sql --out .instances/import-u2-check.sql
```

If `plan` passes, nothing of the import is there: fix the cause and start again from step 2. If it refuses, restore
the bookmark you just noted (step 6).

### 6. Verify

```sh
npx wrangler d1 export DB --remote --output .instances/exports/shared-after.sql
node scripts/import-instance.mjs verify --instance u2 --export <instance.sql> \
  --shared .instances/exports/shared-after.sql --before .instances/exports/shared-before.sql
```

It compares every row of theirs with the instance export, and everyone else's with the export from before. If
someone else logged in between, it says which tables changed; check that this is the reason. If their rows differ,
don't send the link: restore the bookmark from step 5.

```sh
npx wrangler d1 time-travel restore climbing --bookmark=<bookmark from step 5>
```

A restore rolls back **everyone**: whatever anybody logged after the bookmark is lost, and after step 7 that
includes the moved person's new entries. If only the new user's rows are wrong, delete just that user instead:

```sh
node scripts/users.mjs delete <user id>
```

It exports their rows first, then removes them and their `_imports` record, so the instance can be imported again.

`verify` prints the user id. It only works until they start using the new app.

### 7. Send the new link

Give that user id (printed by `verify`) its tokens:

```sh
node scripts/users.mjs rotate <user id> --url <shared app address>
```

It prints the setup link and connector URL once; send them privately, and tell them that you, as administrator,
can read everything they log ([instances.md](instances.md#what-the-owner-can-and-cannot-see)). Their app can't
show the connector URL, so they add it by hand in Claude. The shared app is at a different address,
so it is a fresh install: they open the link, add it to the home screen, add the new Claude connector (and remove
the old one), and enter their routine trigger again if they use automatic reviews.

### 8. Keep the old instance

Leave the Worker, the database and `.instances/u2.tokens` as they are. The instance stays read-only with the
replaced tokens. Removing it is a separate, later decision.
