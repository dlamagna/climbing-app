// The users of the shared database (#187). Runbook: docs/instances.md.
//
//   add --url <app url>              a new member: prints their setup link and connector URL once
//   list                             ids, roles and states
//   deactivate <id> | reactivate <id>
//   rotate <id> --url <app url>      new tokens; the old ones stop working
//   export <id> [--format json|sql]  one user's rows, into .users/exports/
//   delete <id> [--confirm <id>]     export, then remove every row of theirs
//
// Everything goes through `wrangler d1 execute` (--remote, or --local). Only the SHA-256 of a token is stored or
// sent to wrangler; the token itself is printed once and kept nowhere. Nothing here runs in CI.

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const USAGE = `Usage:
  node scripts/users.mjs add --url <app url>
  node scripts/users.mjs list
  node scripts/users.mjs deactivate <id>
  node scripts/users.mjs reactivate <id>
  node scripts/users.mjs rotate <id> --url <app url>
  node scripts/users.mjs export <id> [--format json|sql]
  node scripts/users.mjs delete <id> [--confirm <id>]
Add --local to use the local development database. The URL can also come from CLIMBING_URL.
See docs/instances.md.`;

const DIR = ".users";
const OWNER_ID = 1;
// Which instance became which user (scripts/import-instance.mjs, #188). No migration creates it, so it is only
// there after an import. Never exported.
const IMPORTS = "_imports";
// users.token_hash of a deleted user. The row stays, so their id is never given to anyone else; no token hashes
// to this, so nobody can sign in with it.
const DELETED = "deleted";

/** Every table with a user_id, parents before the tables that reference them. A test keeps it equal to the schema. */
export const USER_TABLES = [
  "profile",
  "checkins",
  "plan",
  "sessions",
  "hang_logs",
  "timer_presets",
  "injuries",
  "injury_updates",
  "benchmarks",
  "coach_notes",
  "coach_runs",
  "coach_questions",
  "climber_notes",
  "app_feedback",
  "connector_use",
  "routine_starts",
  "gym_colors",
  "_routine_secrets",
];
// Tables starting with "_" hold secrets: deleted with the user, never exported (as in worker/export.ts).
const EXPORTED = USER_TABLES.filter((t) => !t.startsWith("_"));

/** The timer presets a new user starts with (#212): what the migrations gave the owner (a test keeps them equal). */
export const DEFAULT_PRESETS = JSON.parse(readFileSync(new URL("./default-presets.json", import.meta.url), "utf8"));

// An expected failure: the message is safe to print.
class Failure extends Error {}

// SQL literal. Only numbers, strings and NULL come out of these tables.
const literal = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`);

const sha256 = (token) => createHash("sha256").update(token).digest("hex");

function userId(text) {
  if (!/^[1-9][0-9]{0,8}$/.test(text ?? "")) throw new Failure("The user id must be a positive number, as shown by `list`.");
  return Number(text);
}

// The origin the links point at. https only, except a local development server.
function appUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    url = null;
  }
  const local = url && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (!url || !(url.protocol === "https:" || (local && url.protocol === "http:"))) {
    throw new Failure("Give the app's address with --url https://... (or CLIMBING_URL). Nothing was changed.");
  }
  return url.origin;
}

// A member's feedback is kept in the owner's rows, marked with their id (worker/sharedFeedback.ts).
const feedbackOf = (id) => `source_instance = 'user:${id}'`;
function rowsOf(table, id) {
  if (table !== "app_feedback") return `user_id = ${id}`;
  // The owner's own feedback, without what members sent; a member's, including what is stored under the owner.
  if (id === OWNER_ID) return `user_id = ${id} AND (source_instance IS NULL OR source_instance NOT LIKE 'user:%')`;
  return `user_id = ${id} OR ${feedbackOf(id)}`;
}

function context(deps, local) {
  // Runs statements (all or nothing) and returns the rows of each. No shell: the SQL is one argument.
  function sql(step, statements) {
    const result = deps.run("wrangler", ["d1", "execute", "DB", local ? "--local" : "--remote", "--json", "--command", statements.join(";\n")]);
    if (result.status !== 0) {
      deps.error(`${result.stdout}\n${result.stderr}`.trim());
      throw new Failure(`${step} failed (exit ${result.status})`);
    }
    try {
      return JSON.parse(result.stdout.slice(result.stdout.search(/^\[/m))).map((r) => r.results);
    } catch {
      throw new Failure(`${step} returned something that is not JSON`);
    }
  }

  function user(id) {
    const [[row]] = sql("Looking up the user", [
      `SELECT id, is_owner, active, created_at, token_hash IS '${DELETED}' AS deleted FROM users WHERE id = ${id}`,
    ]);
    if (!row) throw new Failure(`There is no user ${id}.`);
    return row;
  }

  // A member who has not been deleted: the only users these commands change.
  function member(id, { deletedToo = false } = {}) {
    if (id === OWNER_ID) throw new Failure("That is the owner (user 1): this command never changes them.");
    const row = user(id);
    if (row.is_owner) throw new Failure("That is the owner: this command never changes them.");
    if (row.deleted && !deletedToo) throw new Failure(`User ${id} has been deleted. Add a new user instead.`);
    return row;
  }

  // Refuses to export or delete if the database has a table this checkout does not list: it would be left behind.
  // Returns the tables there are.
  function checkTables() {
    const [rows] = sql("Listing tables", ["SELECT name FROM sqlite_master WHERE type = 'table'"]);
    const names = rows.map((r) => r.name);
    const unknown = names.filter((t) => !/^(sqlite_|d1_|_cf_)/.test(t) && t !== "users" && t !== IMPORTS && !USER_TABLES.includes(t));
    if (unknown.length) {
      throw new Failure(`The database has tables this checkout does not know (${unknown.join(", ")}). Update to the deployed code first.`);
    }
    return names;
  }

  function exportUser(id, format) {
    const row = user(id);
    checkTables();
    const results = sql(
      "Reading the user's rows",
      EXPORTED.map((t) => `SELECT * FROM ${t} WHERE ${rowsOf(t, id)} ORDER BY rowid`),
    );
    const tables = Object.fromEntries(EXPORTED.map((t, i) => [t, results[i]]));
    const stamp = deps.now().toISOString().replace(/[:.]/g, "-");
    const text =
      format === "json"
        ? `${JSON.stringify({ exported_at: deps.now().toISOString(), user_id: id, user: { id, created_at: row.created_at, active: row.active }, tables }, null, 2)}\n`
        : Object.entries(tables)
            .flatMap(([table, rows]) =>
              rows.map((r) => `INSERT INTO ${table} (${Object.keys(r).join(", ")}) VALUES (${Object.values(r).map(literal).join(", ")});\n`),
            )
            .join("");
    mkdirSync(join(deps.root, DIR, "exports"), { recursive: true, mode: 0o700 });
    const file = `${DIR}/exports/user-${id}-${stamp}.${format}`;
    writeFileSync(join(deps.root, file), text, { mode: 0o600, flag: "wx" });
    return file;
  }

  return { sql, user, member, checkTables, exportUser };
}

function printLinks(deps, origin, app, mcp) {
  deps.log("These links contain tokens and are shown only now: send them privately, never paste them anywhere public.");
  deps.log(`Setup link:       ${origin}/#setup=${app}`);
  deps.log(`Claude connector: ${origin}/mcp/${mcp}`);
  deps.log("The connector works once Claude coach is switched on in the app (More → Profile & settings).");
}

function addUser(ctx, deps, origin) {
  const app = deps.token();
  const mcp = deps.token();
  const hash = sha256(app);
  const id = `(SELECT id FROM users WHERE token_hash = '${hash}')`;
  const columns = Object.keys(DEFAULT_PRESETS[0]);
  const results = ctx.sql("Adding the user", [
    `INSERT INTO users (token_hash, mcp_token_hash, is_owner) VALUES ('${hash}', '${sha256(mcp)}', 0)`,
    ...DEFAULT_PRESETS.map(
      (p) => `INSERT INTO timer_presets (${columns.join(", ")}, user_id) VALUES (${columns.map((c) => literal(p[c])).join(", ")}, ${id})`,
    ),
    `SELECT ${id} AS id`,
  ]);
  deps.log(`Added user ${results.at(-1)[0].id}.`);
  printLinks(deps, origin, app, mcp);
}

function rotate(ctx, deps, id, origin) {
  const row = ctx.member(id);
  const app = deps.token();
  const mcp = deps.token();
  ctx.sql("Replacing the tokens", [
    `UPDATE users SET token_hash = '${sha256(app)}', mcp_token_hash = '${sha256(mcp)}' WHERE id = ${id} AND is_owner = 0`,
  ]);
  deps.log(`User ${id} has new tokens; the old ones no longer work.`);
  if (!row.active) deps.log(`They are deactivated: the new ones work after \`reactivate ${id}\`.`);
  printLinks(deps, origin, app, mcp);
}

function list(ctx, deps) {
  const [rows] = ctx.sql("Listing users", [
    `SELECT id, is_owner, active, created_at, token_hash IS '${DELETED}' AS deleted FROM users ORDER BY id`,
  ]);
  deps.log("id  role    state       added");
  for (const u of rows) {
    const state = u.deleted ? "deleted" : u.active ? "active" : "deactivated";
    deps.log(`${String(u.id).padEnd(4)}${(u.is_owner ? "owner" : "member").padEnd(8)}${state.padEnd(12)}${u.created_at.slice(0, 10)}`);
  }
}

async function deleteUser(ctx, deps, id, confirmed) {
  // A deleted user can be deleted again, to finish a run that stopped halfway.
  ctx.member(id, { deletedToo: true });
  const file = ctx.exportUser(id, "json");
  deps.log(`Exported user ${id} to ${file}.`);
  const answer = confirmed ?? (await deps.ask(`This deletes every row of user ${id} for good. Type ${id} to go on: `));
  if (answer !== String(id)) throw new Failure(`Not confirmed: nothing was deleted. The export is in ${file}.`);
  const imported = ctx.checkTables().includes(IMPORTS);
  ctx.sql("Deleting the user", [
    // The row stays, without tokens, so the id is never reused.
    `UPDATE users SET active = 0, token_hash = '${DELETED}', mcp_token_hash = '${DELETED}' WHERE id = ${id} AND id <> ${OWNER_ID} AND is_owner = 0`,
    `DELETE FROM app_feedback WHERE ${feedbackOf(id)}`,
    ...[...USER_TABLES].reverse().map((t) => `DELETE FROM ${t} WHERE user_id = ${id}`),
    // So that the instance they came from can be imported again.
    ...(imported ? [`DELETE FROM ${IMPORTS} WHERE user_id = ${id}`] : []),
  ]);
  deps.log(`User ${id} is deleted. The export stays in ${file}; delete it when you no longer need it.`);
}

// The value of a --name option, removed from args.
function option(args, name) {
  const at = args.indexOf(name);
  if (at === -1) return undefined;
  const [, value] = args.splice(at, 2);
  if (value === undefined) throw new Failure(USAGE);
  return value;
}

// Returns the exit code. `deps` is everything that reaches outside, so tests can replace it.
export async function main(argv, deps) {
  try {
    // Links, ids and exports are for the owner's terminal only.
    if (deps.env.CI || deps.env.GITHUB_ACTIONS) throw new Failure("These commands do not run in CI: its logs are public.");
    const args = [...argv];
    const local = args.includes("--local");
    if (local) args.splice(args.indexOf("--local"), 1);
    const command = args.shift();
    const url = ["add", "rotate"].includes(command) ? option(args, "--url") : undefined;
    const format = command === "export" ? (option(args, "--format") ?? "json") : undefined;
    const confirm = command === "delete" ? option(args, "--confirm") : undefined;
    const takesId = ["deactivate", "reactivate", "rotate", "export", "delete"].includes(command);
    if (!(takesId || command === "add" || command === "list") || args.length !== (takesId ? 1 : 0)) throw new Failure(USAGE);
    if (format !== undefined && format !== "json" && format !== "sql") throw new Failure("--format is json or sql.");
    const id = takesId ? userId(args[0]) : undefined;
    // Checked before anything is changed: without it the new links could not be printed.
    const origin = command === "add" || command === "rotate" ? appUrl(url ?? deps.env.CLIMBING_URL) : undefined;
    const ctx = context(deps, local);

    if (command === "add") addUser(ctx, deps, origin);
    else if (command === "list") list(ctx, deps);
    else if (command === "rotate") rotate(ctx, deps, id, origin);
    else if (command === "export") deps.log(`Exported to ${ctx.exportUser(id, format)}.`);
    else if (command === "delete") await deleteUser(ctx, deps, id, confirm);
    else {
      ctx.member(id);
      const active = command === "reactivate" ? 1 : 0;
      ctx.sql(`${command} user`, [`UPDATE users SET active = ${active} WHERE id = ${id} AND is_owner = 0`]);
      deps.log(`User ${id} is ${active ? "active again" : "deactivated: their tokens are refused"}.`);
    }
    return 0;
  } catch (e) {
    deps.error(e instanceof Failure ? e.message : String(e?.stack ?? e));
    return 1;
  }
}

export function realDeps(spawn = spawnSync) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return {
    root,
    env: process.env,
    run(command, args) {
      // wrangler through node, from node_modules: no shell, so no argument is ever interpreted.
      // Its debug log would keep a second copy of everything a query returns, outside .users/exports.
      const result = spawn(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), ...args], {
        cwd: root,
        env: { ...process.env, WRANGLER_WRITE_LOGS: "false" },
        input: "",
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      });
      return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr || String(result.error ?? "") };
    },
    log: (line) => console.log(line),
    error: (line) => console.error(line),
    token: () => randomBytes(24).toString("hex"),
    now: () => new Date(),
    async ask(question) {
      if (!process.stdin.isTTY) return null;
      const readline = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return (await readline.question(question)).trim();
      } finally {
        readline.close();
      }
    },
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  process.exitCode = await main(process.argv.slice(2), realDeps());
}
