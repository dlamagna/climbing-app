// Applies the migrations with wrangler on a LOCAL D1 database (the real engine: it enforces foreign keys and
// behaves differently from SQLite when tables are rebuilt), twice: on an empty database, and on one holding made-up
// rows from before the shared database (#192). Then imports that database into another one with
// scripts/import-instance.mjs (#188). Never touches Cloudflare: --local on every call, the config is
// written to a temporary directory with a placeholder database id, and CLOUDFLARE_* variables are removed.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const wrangler = join(root, "node_modules", ".bin", "wrangler");
const SNAPSHOT = "0022"; // the last migration before the shared database
const all = readdirSync(join(root, "migrations")).filter((f) => f.endsWith(".sql")).sort();

const env = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CI: "1" };
for (const name of Object.keys(env)) if (name.startsWith("CLOUDFLARE_")) delete env[name];

const work = mkdtempSync(join(tmpdir(), "migration-check-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

function fail(message) {
  console.error(`migration check failed: ${message}`);
  process.exit(1);
}

// A database of its own: a config and a migrations directory holding `files`.
function database(name, files) {
  const dir = join(work, name);
  const migrations = join(dir, "migrations");
  mkdirSync(migrations, { recursive: true });
  const add = (list) => list.forEach((f) => copyFileSync(join(root, "migrations", f), join(migrations, f)));
  add(files);
  const config = join(dir, "wrangler.json");
  writeFileSync(
    config,
    JSON.stringify({
      name: "migration-check",
      compatibility_date: "2026-09-01",
      d1_databases: [{ binding: "DB", database_name: "migration-check", database_id: "00000000-0000-0000-0000-000000000000", migrations_dir: "migrations" }],
    }),
  );
  // The state goes next to the config, in this database's own directory (`d1 export` takes no --persist-to).
  const spawn = (args) => spawnSync(wrangler, ["d1", ...args, "--local", "--config", config], { env, cwd: dir, encoding: "utf8", timeout: 120_000 });
  const run = (...args) => {
    const r = spawn(args);
    if (r.status !== 0) fail(`wrangler d1 ${args.join(" ")} (${name}) ${r.error?.message ?? ""}\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const query = (sql) => {
    const out = run("execute", "DB", "--json", "--command", sql);
    return JSON.parse(out.slice(out.indexOf("[")))[0].results;
  };
  return {
    add,
    query,
    migrate: () => run("migrations", "apply", "DB"),
    file: (path) => run("execute", "DB", "--file", path),
    // For a file that is meant to be refused.
    tryFile: (path) => spawn(["execute", "DB", "--file", path]).status === 0,
    export(name, ...flags) {
      const path = join(work, name);
      run("export", "DB", "--output", path, ...flags);
      return path;
    },
  };
}

const tablesOf = (db) =>
  db
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\'")
    .map((r) => r.name)
    .sort();
const rowsOf = (db, table) => db.query(`SELECT * FROM "${table}" ORDER BY 1, 2`);

const empty = database("empty", all);
empty.migrate();
if (empty.query("PRAGMA foreign_key_check").length) fail("broken foreign keys on an empty database");

const old = database("seeded", all.filter((f) => f.slice(0, 4) <= SNAPSHOT));
old.migrate();
old.file(join(here, `seed-${SNAPSHOT}.sql`));
const before = {};
for (const t of tablesOf(old)) {
  before[t] = rowsOf(old, t);
  if (!before[t].length) fail(`the seed has no row in ${t}`);
}
old.add(all);
old.migrate();
if (old.query("PRAGMA foreign_key_check").length) fail("broken foreign keys after migrating a database with data");
for (const [t, was] of Object.entries(before)) {
  const now = rowsOf(old, t);
  if (now.length !== was.length) fail(`${t} changed its row count`);
  was.forEach((row, i) => {
    for (const [column, value] of Object.entries(row)) if (now[i][column] !== value) fail(`${t}.${column} changed`);
    if (now[i].user_id !== 1) fail(`${t} has a row that is not the owner's`);
  });
}
console.log(`migrations apply on D1: ${all.length} on an empty database, ${Object.keys(before).length} tables kept their rows`);

// The instance import (#188, #211), as the runbook rehearses it: an instance export and a shared database export,
// restored into a local D1, the written file applied to it, and the result verified.
const importer = join(root, "scripts", "import-instance.mjs");
const tool = (...args) => {
  const r = spawnSync(process.execPath, [importer, ...args], { env, encoding: "utf8", timeout: 120_000 });
  if (r.status !== 0) fail(`import-instance ${args[0]}\n${r.stdout}\n${r.stderr}`);
};
const ownerRow = join(work, "owner.sql");
writeFileSync(ownerRow, "INSERT INTO sessions (date, type, duration_min, rpe, client_id, user_id) VALUES ('2030-02-01', 'other', 1, 1, 'made-up-session', 1);\n");
empty.file(ownerRow);
const instanceExport = old.export("instance.sql");
const sharedExport = empty.export("shared.sql");
const importFile = join(work, "import.sql");
tool("plan", "--instance", "u2", "--export", instanceExport, "--shared", sharedExport, "--out", importFile);

// A full export cannot be executed back (it inserts into tables before the ones they link to exist), so the copy is
// restored from a schema-only and a data-only export.
const rehearsal = database("rehearsal", all);
rehearsal.file(empty.export("shared-schema.sql", "--no-data"));
rehearsal.file(empty.export("shared-data.sql", "--no-schema"));
const restoredRows = (db) => JSON.stringify(tablesOf(db).map((t) => [t, rowsOf(db, t)]));
if (restoredRows(rehearsal) !== restoredRows(empty)) fail("the restored copy differs from the original");
const everything = () => JSON.stringify(tablesOf(rehearsal).map((t) => [t, rowsOf(rehearsal, t)]));
const restored = everything();
const exported = () => readFileSync(rehearsal.export("state.sql"), "utf8");
const untouched = exported();

// A check that fails at the very end must undo everything before it.
const broken = join(work, "broken.sql");
const good = readFileSync(importFile, "utf8");
writeFileSync(broken, good.replace("DROP TABLE _import_offsets;", "INSERT INTO _import_checks (ok) VALUES (0);\nDROP TABLE _import_offsets;"));
if (readFileSync(broken, "utf8") === good) fail("the failing check was not added");
if (rehearsal.tryFile(broken)) fail("an import with a failing check was accepted");
if (everything() !== restored) fail("a failed import left something behind");
// The runbook's comparison: two exports of an unchanged database are the same file.
if (exported() !== untouched) fail("the export changed after a failed import");

rehearsal.file(importFile);
if (rehearsal.query("PRAGMA foreign_key_check").length) fail("broken foreign keys after the import");
tool("verify", "--instance", "u2", "--export", instanceExport, "--shared", rehearsal.export("after.sql"), "--before", sharedExport);
const once = everything();
if (rehearsal.tryFile(importFile)) fail("a second import was accepted");
if (everything() !== once) fail("a refused second import changed something");
console.log("instance import on D1: restored, imported, verified; a failed or repeated import changes nothing");
