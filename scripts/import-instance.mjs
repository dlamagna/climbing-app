// Moves a single-user instance database into the shared one as a new user (#188, #211). Runbook:
// docs/shared-database-cutover.md. It reads export files and writes an SQL file; it never runs wrangler or
// reaches Cloudflare. Applying the file is a separate step, done by the owner.
//
//   plan   --instance u2 --export <instance.sql> --shared <shared.sql> --out <import.sql> [--coach on|off]
//   verify --instance u2 --export <instance.sql> --shared <shared-after.sql> [--before <shared.sql>] [--coach on|off]
//
// The exports, the written file and the printed counts are personal data: keep them out of the repo.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const USAGE = `Usage:
  node scripts/import-instance.mjs plan --instance u2 --export <instance.sql> --shared <shared.sql> --out <import.sql> [--coach on|off]
  node scripts/import-instance.mjs verify --instance u2 --export <instance.sql> --shared <shared-after.sql> [--before <shared.sql>] [--coach on|off]
See docs/shared-database-cutover.md.`;

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const MAX_STATEMENT_BYTES = 100_000; // D1's limit
// Links with no foreign key, so nothing in the database catches a stale value.
const SOFT_LINKS = [{ table: "routine_starts", column: "session_id", parent: "sessions" }];
// Columns ending in _id that are not links to a row.
const NOT_LINKS = new Set(["user_id", "client_id"]);
// Tables whose rows would be the same in two exports of one person, apart from ids.
const IDENTIFYING = ["sessions", "hang_logs", "checkins"];
const COACH = "coach_enabled";

// An expected failure: the message is printed without a stack.
class Failure extends Error {}

const repoMigrations = () => readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const all = (db, sql, ...params) => db.prepare(sql).all(...params);
const one = (db, sql, ...params) => db.prepare(sql).get(...params);
const columnsOf = (db, table) => all(db, `PRAGMA table_info("${table}")`).map((c) => c.name);
const hasTable = (db, table) => Boolean(one(db, "SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?", table));

// A D1 export (or any SQL dump) as an in-memory database.
export function loadDump(text) {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  try {
    db.exec(text);
  } catch (e) {
    throw new Failure(`The export could not be read: ${e.message}`);
  }
  db.exec("PRAGMA foreign_keys = ON"); // D1 enforces them
  return db;
}

// Runs the import file as D1 does: in one transaction.
export function applyImport(db, sql) {
  db.exec("BEGIN");
  try {
    db.exec(sql);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

// The tables holding users' rows. Tables starting with "_" hold secrets or bookkeeping and are never copied.
const userTables = (db) =>
  all(db, "SELECT name FROM sqlite_master WHERE type = 'table'")
    .map((r) => r.name)
    .filter((t) => !/^(sqlite_|d1_|_)/.test(t) && columnsOf(db, t).includes("user_id"))
    .sort();

// Every column that holds another row's id.
export function links(db) {
  const found = [];
  for (const table of userTables(db)) {
    const foreign = all(db, `PRAGMA foreign_key_list("${table}")`).map((f) => ({ table, column: f.from, parent: f.table }));
    found.push(...foreign, ...SOFT_LINKS.filter((l) => l.table === table && !foreign.some((f) => f.column === l.column)));
    for (const column of columnsOf(db, table)) {
      if (column.endsWith("_id") && !NOT_LINKS.has(column) && !found.some((l) => l.table === table && l.column === column)) {
        throw new Failure(`${table}.${column} looks like a link to another row, and the import does not know it. Add it to the import first.`);
      }
    }
  }
  return found;
}

// Tables with an integer id that must be renumbered (connector_use's id is always 1, per user).
const renumbered = (db, table) => /\bAUTOINCREMENT\b/i.test(one(db, "SELECT sql FROM sqlite_master WHERE name = ?", table).sql);

// Parents before the tables that link to them.
function ordered(db) {
  const found = links(db);
  const done = [];
  const visit = (table) => {
    if (done.includes(table)) return;
    for (const l of found.filter((l) => l.table === table && l.parent !== table)) visit(l.parent);
    done.push(table);
  };
  userTables(db).forEach(visit);
  return done;
}

const appliedTo = (db) => (hasTable(db, "d1_migrations") ? all(db, "SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name) : []);

// The instance export, checked and brought to the shape its rows will have in the shared database.
function readInstance(text, coach) {
  const db = loadDump(text);
  const repo = repoMigrations();
  const applied = appliedTo(db);
  if (!applied.length || applied.some((name, i) => repo[i] !== name)) {
    throw new Failure("The instance export's migrations do not match this checkout. Update the checkout, or export the database itself.");
  }
  for (const f of repo.slice(applied.length)) db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));

  const owners = hasTable(db, "users") ? one(db, "SELECT COUNT(*) AS n FROM users").n : 0;
  const others = userTables(db).filter((t) => one(db, `SELECT COUNT(*) AS n FROM "${t}" WHERE user_id != 1`).n);
  if (owners !== 1 || others.length) throw new Failure("The instance export must hold exactly one user. Is it the right file?");
  if (all(db, "PRAGMA foreign_key_check").length) throw new Failure("The instance export has broken links between its rows.");

  // Links to rows deleted since would point at someone else's row once renumbered.
  for (const l of links(db)) {
    db.exec(`UPDATE "${l.table}" SET ${l.column} = NULL WHERE ${l.column} IS NOT NULL AND ${l.column} NOT IN (SELECT id FROM "${l.parent}")`);
  }

  // The coach switch is saved explicitly, so it does not depend on what the shared database infers.
  const saved = one(db, "SELECT value FROM profile WHERE key = ?", COACH)?.value;
  const used = () =>
    Boolean(
      one(
        db,
        `SELECT EXISTS (SELECT 1 FROM connector_use) OR EXISTS (SELECT 1 FROM coach_runs) OR EXISTS (SELECT 1 FROM coach_notes)
           OR EXISTS (SELECT 1 FROM coach_questions WHERE topic IS NULL) AS used`,
      ).used,
    );
  const on = coach ? coach === "on" : saved ? saved.startsWith("on") : used();
  const newest = (upTo) => one(db, "SELECT COALESCE(MAX(id), 0) AS id FROM sessions WHERE id <= ?", upTo).id;
  const at = /^on:(\d+)$/.exec(saved ?? "")?.[1];
  let value = "off";
  if (on && saved?.startsWith("on")) value = at === undefined ? saved : `on:${newest(Number(at))}`;
  else if (on) value = saved ? `on:${newest(Number.MAX_SAFE_INTEGER)}` : "on";
  // No clock: verify reads the export again later and must arrive at the same row.
  if (saved === undefined) db.prepare("INSERT INTO profile (key, value, updated_at, user_id) VALUES (?, ?, '1970-01-01T00:00:00Z', 1)").run(COACH, value);
  else db.prepare("UPDATE profile SET value = ? WHERE key = ?").run(value, COACH);

  // Feedback from another user never reaches a Claude run without the owner's approval (#147, #209).
  db.exec("UPDATE app_feedback SET status = 'waiting_approval' WHERE status IN ('new', 'approved')");
  return db;
}

// One user's rows with ids and links replaced by their position, so that two databases can be compared.
function canonical(db, user) {
  const found = links(db);
  const position = {};
  const tables = {};
  for (const table of ordered(db)) {
    const columns = columnsOf(db, table).filter((c) => c !== "user_id").sort();
    const key = columns.includes("id") ? "id" : columns.includes("date") ? "date" : "key";
    const rows = all(db, `SELECT * FROM "${table}" WHERE user_id = ? ORDER BY ${key}`, user);
    if (renumbered(db, table)) position[table] = new Map(rows.map((r, i) => [r.id, i + 1]));
    tables[table] = rows.map((row) =>
      columns.map((column) => {
        if (column === "id" && position[table]) return position[table].get(row.id);
        const link = found.find((l) => l.table === table && l.column === column);
        if (link && row[column] !== null) return position[link.parent].get(row[column]) ?? "broken link";
        const at = table === "profile" && column === "value" && row.key === COACH && /^on:(\d+)$/.exec(row.value)?.[1];
        if (at) return `on:${one(db, "SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND id <= ?", user, Number(at)).n}`;
        return row[column];
      }),
    );
  }
  return tables;
}

const loadOf = (db, user) => one(db, "SELECT COALESCE(SUM(duration_min * rpe), 0) AS n FROM sessions WHERE user_id = ?", user).n;
const checksum = (tables) => createHash("sha256").update(JSON.stringify(Object.entries(tables).sort())).digest("hex");

// Text that a SQL splitter or comment stripper could trip over is written as bytes.
function literal(value) {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") throw new Failure("The export holds a value that is neither text nor a number.");
  if (/[\x00-\x1f]|--|\/\*|begin/i.test(value)) return `CAST(X'${Buffer.from(value, "utf8").toString("hex")}' AS TEXT)`;
  return `'${value.replaceAll("'", "''")}'`;
}

// The SQL that adds the instance's user to the shared database. It holds no BEGIN (D1 refuses it): D1 runs a file
// as one transaction, and any failed check at the end rolls all of it back.
function importSql(source, instance) {
  const found = links(source);
  const tables = ordered(source);
  const user = `(SELECT user_id FROM _imports WHERE source = '${instance}')`;
  const offset = (table) => `(SELECT off FROM _import_offsets WHERE tbl = '${table}')`;
  const check = (condition) => `INSERT INTO _import_checks (ok) SELECT COALESCE((${condition}), 0);`;
  const repo = repoMigrations();

  const sql = [
    "CREATE TABLE _import_checks (ok INTEGER, CONSTRAINT import_check_failed CHECK (ok = 1));",
    check(`(SELECT COUNT(*) FROM d1_migrations) = ${repo.length} AND EXISTS (SELECT 1 FROM d1_migrations WHERE name = '${repo.at(-1)}')`),
    "CREATE TABLE IF NOT EXISTS _imports (source TEXT PRIMARY KEY, user_id INTEGER NOT NULL, imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')));",
    // Fails when this instance was imported before.
    `INSERT INTO _imports (source, user_id) SELECT '${instance}', COALESCE(MAX(id), 0) + 1 FROM users;`,
    `INSERT INTO users (id, is_owner, active) SELECT user_id, 0, 1 FROM _imports WHERE source = '${instance}';`,
    "CREATE TABLE _import_offsets (tbl TEXT PRIMARY KEY, off INTEGER NOT NULL);",
    "CREATE TABLE _import_before (tbl TEXT PRIMARY KEY, n INTEGER NOT NULL);",
  ];
  for (const table of tables) {
    sql.push(`INSERT INTO _import_before (tbl, n) SELECT '${table}', COUNT(*) FROM ${table};`);
    if (renumbered(source, table)) {
      sql.push(
        `INSERT INTO _import_offsets (tbl, off) SELECT '${table}', MAX(COALESCE((SELECT seq FROM sqlite_sequence WHERE name = '${table}'), 0), COALESCE((SELECT MAX(id) FROM ${table}), 0));`,
      );
    }
  }

  const counts = {};
  for (const table of tables) {
    const columns = columnsOf(source, table);
    const rows = all(source, `SELECT * FROM "${table}" ORDER BY rowid`);
    counts[table] = rows.length;
    for (const row of rows) {
      const values = columns.map((column) => {
        if (column === "user_id") return user;
        if (column === "id" && renumbered(source, table)) return `${row.id} + ${offset(table)}`;
        const link = found.find((l) => l.table === table && l.column === column);
        if (link && row[column] !== null) return `${row[column]} + ${offset(link.parent)}`;
        // The coach switch names the newest session at the time it was switched on.
        const at = table === "profile" && column === "value" && row.key === COACH && /^on:(\d+)$/.exec(row.value)?.[1];
        if (at) return `'on:' || (${at} + ${offset("sessions")})`;
        return literal(row[column]);
      });
      const statement = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${values.join(", ")});`;
      if (Buffer.byteLength(statement) > MAX_STATEMENT_BYTES) throw new Failure(`A row of ${table} is too large for one D1 statement.`);
      sql.push(statement);
    }
  }

  for (const table of tables) {
    sql.push(
      check(`(SELECT COUNT(*) FROM ${table} WHERE user_id = ${user}) = ${counts[table]}`),
      check(`(SELECT COUNT(*) FROM ${table} WHERE user_id != ${user}) = (SELECT n FROM _import_before WHERE tbl = '${table}')`),
    );
  }
  for (const l of found) {
    sql.push(
      check(`NOT EXISTS (SELECT 1 FROM ${l.table} c WHERE c.user_id = ${user} AND c.${l.column} IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ${l.parent} p WHERE p.id = c.${l.column} AND p.user_id = ${user}))`.replace(/\s+/g, " ")),
    );
  }
  sql.push(
    check(`(SELECT COALESCE(SUM(duration_min * rpe), 0) FROM sessions WHERE user_id = ${user}) = ${loadOf(source, 1)}`),
    check(`(SELECT COUNT(*) FROM users WHERE is_owner = 1) = 1 AND (SELECT is_owner FROM users WHERE id = ${user}) = 0`),
    "DROP TABLE _import_offsets;",
    "DROP TABLE _import_before;",
    "DROP TABLE _import_checks;",
  );
  return `${sql.join("\n")}\n`;
}

const importedUser = (db, instance) => (hasTable(db, "_imports") ? one(db, "SELECT user_id FROM _imports WHERE source = ?", instance)?.user_id : undefined);

function readShared(text) {
  const db = loadDump(text);
  if (appliedTo(db).join() !== repoMigrations().join()) {
    throw new Failure("The shared database export's migrations differ from this checkout. Deploy first, use an up-to-date checkout, and export again.");
  }
  return db;
}

// Compares the instance with the user it became.
function verify(source, shared, instance, before) {
  // The import drops its helper tables last, so one still there means a failed file was not rolled back.
  const left = all(shared, "SELECT name FROM sqlite_master WHERE name IN ('_import_checks', '_import_offsets', '_import_before')").map((r) => r.name);
  if (left.length) throw new Failure(`Verification failed: the import left ${left.join(", ")} behind, so it did not run as one transaction.`);
  const user = importedUser(shared, instance);
  if (user === undefined) throw new Failure(`${instance} is not in the shared database.`);
  const expected = canonical(source, 1);
  const actual = canonical(shared, user);
  const differs = Object.keys(expected).filter((t) => JSON.stringify(expected[t]) !== JSON.stringify(actual[t]));
  if (differs.length) throw new Failure(`Verification failed: ${differs.join(", ")} differ from the instance export.`);
  if (one(shared, "SELECT active FROM users WHERE id = ?", user)?.active !== 1) throw new Failure("Verification failed: the imported user is not active.");
  if (one(shared, "SELECT is_owner FROM users WHERE id = ?", user)?.is_owner !== 0 || one(shared, "SELECT COUNT(*) AS n FROM users WHERE is_owner = 1").n !== 1) {
    throw new Failure("Verification failed: the shared database must have one owner, and the imported user must not be it.");
  }
  if (before) {
    const changed = [...userTables(before), "users"].filter((t) => {
      const owner = t === "users" ? "id" : "user_id";
      const rows = (db) => JSON.stringify(all(db, `SELECT * FROM "${t}" WHERE ${owner} != ? ORDER BY rowid`, user));
      return rows(before) !== rows(shared);
    });
    if (changed.length) {
      throw new Failure(`Verification failed: other users' rows changed in ${changed.join(", ")} (check whether someone logged between the two exports).`);
    }
  }
  return { user, tables: actual };
}

function report(log, tables, load) {
  for (const [table, rows] of Object.entries(tables).sort()) log(`  ${table.padEnd(16)} ${rows.length}`);
  log(`Training load: ${load}`);
  log(`Checksum: ${checksum(tables)}`);
}

// Returns the exit code. `deps` is where the output goes, so tests can read it.
export function main(argv, deps) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: Object.fromEntries(["instance", "export", "shared", "out", "before", "coach"].map((n) => [n, { type: "string" }])),
    });
    const [command, ...rest] = positionals;
    const { instance, out, coach, before } = values;
    if (!["plan", "verify"].includes(command) || rest.length || !instance || !values.export || !values.shared) throw new Failure(USAGE);
    if (command === "plan" ? !out || before : out) throw new Failure(USAGE);
    if (!/^u[0-9]+$/.test(instance)) throw new Failure('The instance id must be "u" and a number, e.g. u2.');
    if (coach !== undefined && coach !== "on" && coach !== "off") throw new Failure('--coach is "on" or "off".');

    const read = (path) => readFileSync(path, "utf8");
    const source = readInstance(read(values.export), coach);
    const shared = readShared(read(values.shared));

    if (command === "verify") {
      const { user, tables } = verify(source, shared, instance, before ? readShared(read(before)) : null);
      report(deps.log, tables, loadOf(shared, user));
      deps.log(`Verified: ${instance} is user ${user}, and matches its export.`);
      return 0;
    }

    if (importedUser(shared, instance) !== undefined) throw new Failure(`${instance} is already imported. Nothing was written.`);
    for (const table of IDENTIFYING) {
      const skip = new Set(["id", "user_id", ...links(source).filter((l) => l.table === table).map((l) => l.column)]);
      const columns = columnsOf(source, table).filter((c) => !skip.has(c));
      const find = shared.prepare(`SELECT 1 AS x FROM ${table} WHERE ${columns.map((c) => `${c} IS ?`).join(" AND ")}`);
      if (all(source, `SELECT * FROM ${table}`).some((row) => find.get(...columns.map((c) => row[c])))) {
        throw new Failure(`The shared database already holds rows of this export (${table}): this person looks already imported. Nothing was written.`);
      }
    }

    const sql = importSql(source, instance);
    const rehearsal = readShared(read(values.shared));
    try {
      applyImport(rehearsal, sql);
    } catch (e) {
      throw new Failure(`The import failed on a copy of the shared database, so nothing was written: ${e.message}`);
    }
    const { user, tables } = verify(source, rehearsal, instance, shared);
    try {
      writeFileSync(out, sql, { flag: "wx", mode: 0o600 });
    } catch (e) {
      throw new Failure(e.code === "EEXIST" ? `${out} already exists. Nothing was written.` : e.message);
    }
    report(deps.log, tables, loadOf(rehearsal, user));
    deps.log(`Written to ${out}. Rehearsed on a copy: ${instance} becomes user ${user}. Nothing has been applied.`);
    return 0;
  } catch (e) {
    deps.error(e instanceof Failure ? e.message : String(e?.stack ?? e));
    return 1;
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  process.exitCode = main(process.argv.slice(2), { log: (l) => console.log(l), error: (l) => console.error(l) });
}
