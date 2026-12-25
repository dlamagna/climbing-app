// #188, #211: moving a single-user instance database into the shared one. Files and in-memory SQLite only; all data
// is made up, on a schema built from the migrations.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCOPED_TABLES } from "../worker/scoped";
import { migratedSqlite } from "../worker/testkit";
import { applyImport, links, loadDump, main } from "./import-instance.mjs";

const MIGRATIONS = readdirSync(join(import.meta.dirname, "..", "migrations")).filter((f) => f.endsWith(".sql")).sort();
const TABLES = SCOPED_TABLES.filter((t) => !t.startsWith("_"));

// What D1's export looks like: the schema, then one INSERT per row, with the list of applied migrations.
function dump(db, applied = MIGRATIONS) {
  const lit = (v) => (v === null ? "NULL" : typeof v === "string" ? `'${v.replaceAll("'", "''")}'` : String(v));
  const out = [
    "PRAGMA defer_foreign_keys=TRUE;",
    'CREATE TABLE "d1_migrations"(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT);',
    ...applied.map((name, i) => `INSERT INTO "d1_migrations" VALUES(${i + 1},'${name}','2030-01-01');`),
  ];
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name != 'd1_migrations'").all();
  for (const t of objects.filter((o) => o.type === "table")) {
    out.push(`${t.sql};`);
    for (const row of db.prepare(`SELECT * FROM "${t.name}"`).all())
      out.push(`INSERT INTO "${t.name}" (${Object.keys(row).map((c) => `"${c}"`)}) VALUES(${Object.values(row).map(lit)});`);
  }
  out.push("DELETE FROM sqlite_sequence;");
  for (const s of db.prepare("SELECT name, seq FROM sqlite_sequence").all()) out.push(`INSERT INTO sqlite_sequence VALUES('${s.name}',${s.seq});`);
  for (const i of objects.filter((o) => o.type !== "table")) out.push(`${i.sql};`);
  return `${out.join("\n")}\n`;
}

const NOTE = "made-up; it's got -- dashes, /* stars */ and\na second line: BEGIN TRANSACTION";
const run = (db, sql, ...p) => Number(db.prepare(sql).run(...p).lastInsertRowid);

// Made-up data with a row in every table and every kind of link. `tag` tells two people's rows apart; the dates,
// client ids, profile keys, topics and preset names are the same for everyone, to collide on purpose.
function fill(db, user, tag) {
  const at = `2030-01-05T10:00:0${tag}Z`;
  const u = Number(user);
  run(db, "INSERT INTO checkins (date, sleep_hours, note, updated_at, user_id) VALUES ('2030-01-05', 7.5, ?, ?, ?)", `made-up ${tag}`, at, u);
  run(db, "INSERT INTO profile (key, value, user_id) VALUES ('goal', ?, ?)", `made-up goal ${tag}`, u);
  run(db, "INSERT INTO profile (key, value, user_id) VALUES ('timezone', 'Etc/UTC', ?)", u);
  run(db, "INSERT INTO plan (date, title, user_id, created_at) VALUES ('2030-01-04', 'made-up deleted', ?, ?)", u, at);
  db.prepare("DELETE FROM plan WHERE title = 'made-up deleted'").run(); // leaves a gap in the ids
  const plan = run(db, "INSERT INTO plan (date, title, user_id, created_at) VALUES ('2030-01-05', 'made-up plan', ?, ?)", u, at);
  const gone = run(db, "INSERT INTO sessions (date, type, duration_min, rpe, user_id, created_at) VALUES ('2030-01-03', 'other', 1, 1, ?, ?)", u, at);
  db.prepare("DELETE FROM sessions WHERE id = ?").run(gone);
  const s1 = run(db, "INSERT INTO sessions (date, type, duration_min, rpe, notes, plan_id, client_id, user_id, created_at) VALUES ('2030-01-05', 'boulder', 60, 6, ?, ?, 'same-client', ?, ?)", NOTE, plan, u, at);
  const s2 = run(db, "INSERT INTO sessions (date, type, duration_min, rpe, client_id, user_id, created_at) VALUES ('2030-01-06', 'hangboard', 20, 5, 'same-hang:session', ?, ?)", u, at);
  run(db, "INSERT INTO hang_logs (date, preset, on_s, off_s, reps, sets, set_rest_s, completed_reps, client_id, user_id, created_at) VALUES ('2030-01-06', 'made-up', 7, 3, 6, 1, 0, 6, 'same-hang', ?, ?)", u, at);
  const injury = run(db, "INSERT INTO injuries (body_part, started_on, session_id, client_id, user_id, created_at) VALUES ('made-up', '2030-01-05', ?, 'same-injury', ?, ?)", s1, u, at);
  run(db, "INSERT INTO injury_updates (injury_id, date, pain, user_id, created_at) VALUES (?, '2030-01-06', 2, ?, ?)", injury, u, at);
  run(db, "INSERT INTO benchmarks (date, name, value, session_id, user_id, created_at) VALUES ('2030-01-06', 'made-up', ?, ?, ?, ?)", `${tag}`, s2, u, at);
  run(db, "INSERT INTO coach_notes (date, text, user_id, created_at) VALUES ('2030-01-05', ?, ?, ?)", `made-up ${tag}`, u, at);
  run(db, "INSERT INTO climber_notes (text, client_id, user_id, created_at) VALUES (?, 'same-note', ?, ?)", `made-up ${tag}`, u, at);
  const coachRun = run(db, "INSERT INTO coach_runs (outcome, seen_through, user_id, created_at) VALUES ('no_change', ?, ?, ?)", at, u, at);
  run(db, "INSERT INTO coach_questions (question, topic, run_id, user_id, created_at) VALUES (?, 'week_days:2030-01-07', ?, ?, ?)", `made-up ${tag}?`, coachRun, u, at);
  run(db, "INSERT INTO app_feedback (text, client_id, user_id, created_at) VALUES (?, 'same-feedback', ?, ?)", `made-up ${tag}`, u, at);
  run(db, "INSERT INTO routine_starts (routine, started_by, session_id, status, user_id, created_at) VALUES ('review', 'session', ?, 'started', ?, ?)", s2, u, at);
  run(db, "INSERT INTO routine_starts (routine, started_by, session_id, status, user_id, created_at) VALUES ('review', 'session', ?, 'started', ?, ?)", gone, u, at);
  run(db, "INSERT OR IGNORE INTO connector_use (id, first_used_at, user_id) VALUES (1, ?, ?)", at, u);
  run(db, "INSERT INTO _routine_secrets (routine, url, token, user_id) VALUES ('review', 'made-up-url', ?, ?)", `secret-${tag}`, u);
  run(db, "INSERT INTO gym_colors (outdoor, gym_key, slot, created_at, user_id) VALUES (0, 'made-up hall', 0, ?, ?)", at, u);
  return { plan, s1, s2, injury, coachRun };
}

function instanceDb() {
  const db = migratedSqlite();
  fill(db, 1, 2);
  run(db, "UPDATE profile SET value = ? WHERE key = 'goal'", "made-up goal 2");
  run(db, "INSERT OR REPLACE INTO profile (key, value, user_id) VALUES ('coach_enabled', 'on:3', 1)");
  return db;
}

// The owner and a second user, both with data.
function sharedDb() {
  const db = migratedSqlite();
  fill(db, 1, 1);
  run(db, "INSERT INTO users (id) VALUES (2)");
  run(db, "INSERT INTO timer_presets (name, prep_s, on_s, off_s, reps, sets, set_rest_s, user_id) VALUES ('Warm-up', 1, 1, 1, 1, 1, 0, 2)");
  fill(db, 2, 3);
  return db;
}

let dir, lines;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "import-"));
  lines = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = (name) => join(dir, name);
const write = (name, text) => (writeFileSync(file(name), text), file(name));
const deps = { log: (l) => lines.push(l), error: (l) => lines.push(l) };
const out = () => lines.join("\n");
const rows = (db, sql, ...p) => db.prepare(sql).all(...p).map((r) => ({ ...r }));
const everything = (db, where = "1") => Object.fromEntries(TABLES.map((t) => [t, rows(db, `SELECT * FROM ${t} WHERE ${where} ORDER BY rowid`)]));

// Runs "plan" and, when it succeeds, applies the written file to a copy of the shared database, as D1 would.
function plan({ instance = instanceDb(), shared = sharedDb(), id = "u2", flags = [], name = "import.sql" } = {}) {
  const code = main(["plan", "--instance", id, "--export", write("instance.sql", dump(instance)), "--shared", write("shared.sql", dump(shared)), "--out", file(name), ...flags], deps);
  return { code, instance, shared, sql: code === 0 ? readFileSync(file(name), "utf8") : null };
}
function imported(options) {
  const p = plan(options);
  expect(out()).not.toMatch(/failed/i);
  expect(p.code).toBe(0);
  const db = loadDump(dump(p.shared));
  applyImport(db, p.sql);
  return { ...p, db, user: 3 };
}

describe("#188 import", () => {
  it("#188 adds the instance as a new user and leaves the other users' rows untouched", () => {
    const { db, shared, instance, user } = imported();
    expect(everything(db, `user_id != ${user}`)).toEqual(everything(shared));
    for (const t of TABLES) {
      const was = rows(instance, `SELECT COUNT(*) AS n FROM ${t}`)[0].n;
      expect([t, rows(db, `SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ?`, user)[0].n]).toEqual([t, was]);
    }
    expect(rows(db, "PRAGMA foreign_key_check")).toEqual([]);
    expect(rows(db, "SELECT name FROM sqlite_master WHERE name LIKE '\\_import\\_%' ESCAPE '\\'")).toEqual([]);
  });

  it("#210 the imported user is an active member, and the database still has one owner", () => {
    const { db, user } = imported();
    expect(rows(db, "SELECT id, is_owner, active, token_hash, mcp_token_hash FROM users WHERE id = ?", user)).toEqual([
      { id: user, is_owner: 0, active: 1, token_hash: null, mcp_token_hash: null },
    ]);
    expect(rows(db, "SELECT id FROM users WHERE is_owner = 1")).toEqual([{ id: 1 }]);
  });

  it("#208 every insert names user_id, so none can fall back to the default of 1", () => {
    const { sql } = imported();
    const inserts = sql.split("\n").filter((l) => TABLES.some((t) => l.startsWith(`INSERT INTO ${t} `)));
    expect(inserts.length).toBeGreaterThan(TABLES.length);
    for (const line of inserts) expect(line).toMatch(/^INSERT INTO \w+ \([^)]*\buser_id\b/);
  });

  it("#208 a row that lands on another user fails the whole import", () => {
    const { sql, shared } = plan();
    const broken = sql.replace(/^(INSERT INTO coach_notes .*?)\(SELECT user_id FROM _imports WHERE source = 'u2'\)/m, "$11");
    expect(broken).not.toBe(sql);
    const db = loadDump(dump(shared));
    expect(() => applyImport(db, broken)).toThrow(/import_check_failed/);
    expect(everything(db)).toEqual(everything(shared));
    expect(rows(db, "SELECT COUNT(*) AS n FROM users")).toEqual([{ n: 2 }]);
  });

  it("#211 lists every id link in the schema, the one without a foreign key included", () => {
    const db = migratedSqlite();
    const declared = links(db).map((l) => `${l.table}.${l.column}->${l.parent}`).sort();
    expect(declared).toEqual([
      "benchmarks.session_id->sessions",
      "coach_questions.run_id->coach_runs",
      "injuries.session_id->sessions",
      "injury_updates.injury_id->injuries",
      "routine_starts.session_id->sessions",
      "sessions.plan_id->plan",
    ]);
    db.exec("ALTER TABLE coach_notes ADD COLUMN plan_id INTEGER");
    expect(() => links(db)).toThrow(/coach_notes\.plan_id/);
  });

  it("#188 gives rows new ids and keeps every link pointing at the same row", () => {
    const { db, user } = imported();
    const one = (sql) => rows(db, sql, user);
    expect(one("SELECT p.title, s.date FROM sessions s JOIN plan p ON p.id = s.plan_id AND p.user_id = s.user_id WHERE s.user_id = ?")).toEqual([{ title: "made-up plan", date: "2030-01-05" }]);
    expect(one("SELECT s.date FROM injuries i JOIN sessions s ON s.id = i.session_id AND s.user_id = i.user_id WHERE i.user_id = ?")).toEqual([{ date: "2030-01-05" }]);
    expect(one("SELECT i.body_part, u.pain FROM injury_updates u JOIN injuries i ON i.id = u.injury_id AND i.user_id = u.user_id WHERE u.user_id = ?")).toEqual([{ body_part: "made-up", pain: 2 }]);
    expect(one("SELECT s.date FROM benchmarks b JOIN sessions s ON s.id = b.session_id AND s.user_id = b.user_id WHERE b.user_id = ?")).toEqual([{ date: "2030-01-06" }]);
    expect(one("SELECT r.seen_through FROM coach_questions q JOIN coach_runs r ON r.id = q.run_id AND r.user_id = q.user_id WHERE q.user_id = ?")).toEqual([{ seen_through: "2030-01-05T10:00:02Z" }]);
    // The second start followed up a session that was deleted since: it must not point at anyone else's.
    expect(one("SELECT s.date FROM routine_starts r LEFT JOIN sessions s ON s.id = r.session_id WHERE r.user_id = ? ORDER BY r.id")).toEqual([{ date: "2030-01-06" }, { date: null }]);
    expect(one("SELECT session_id FROM routine_starts WHERE user_id = ? AND session_id IS NOT NULL")).toHaveLength(1);
    // New rows never reuse an imported id.
    const max = rows(db, "SELECT MAX(id) AS n FROM sessions")[0].n;
    expect(run(db, "INSERT INTO sessions (date, type, duration_min, rpe, user_id) VALUES ('2030-02-01', 'other', 1, 1, 1)")).toBeGreaterThan(max);
  });

  it("#188 keeps client ids and natural keys that another user also has", () => {
    const { db, user } = imported();
    expect(rows(db, "SELECT COUNT(*) AS n FROM sessions WHERE client_id = 'same-client'")).toEqual([{ n: 3 }]);
    expect(rows(db, "SELECT COUNT(*) AS n FROM checkins WHERE date = '2030-01-05'")).toEqual([{ n: 3 }]);
    expect(rows(db, "SELECT COUNT(*) AS n FROM coach_questions WHERE topic = 'week_days:2030-01-07'")).toEqual([{ n: 3 }]);
    expect(rows(db, "SELECT value FROM profile WHERE key = 'timezone' AND user_id = ?", user)).toEqual([{ value: "Etc/UTC" }]);
    // The instance's own presets, once each: nothing is added from the other users' or the defaults.
    expect(rows(db, "SELECT name, COUNT(*) AS n FROM timer_presets WHERE user_id = ? GROUP BY name HAVING n > 1", user)).toEqual([]);
    expect(rows(db, "SELECT notes FROM sessions WHERE client_id = 'same-client' AND user_id = ?", user)).toEqual([{ notes: NOTE }]);
  });

  it("#211 skips the routine secret and keeps the instance's feedback away from any Claude run", () => {
    const { db, sql, user } = imported();
    expect(sql).not.toContain("secret-2");
    expect(rows(db, "SELECT * FROM _routine_secrets WHERE user_id = ?", user)).toEqual([]);
    expect(rows(db, "SELECT status, source_instance FROM app_feedback WHERE user_id = ?", user)).toEqual([{ status: "waiting_approval", source_instance: null }]);
  });

  it("#211 keeps the coach choice, with the session it was switched on at remapped", () => {
    const { db, user } = imported();
    const [{ value }] = rows(db, "SELECT value FROM profile WHERE key = 'coach_enabled' AND user_id = ?", user);
    // Made at session 3 of the instance, which is the newer of its two sessions.
    const ids = rows(db, "SELECT id FROM sessions WHERE user_id = ? ORDER BY id", user).map((r) => r.id);
    expect(value).toBe(`on:${ids[1]}`);
  });

  it.each([
    ["a copy that used a connector", () => instanceDb(), [], "on"],
    ["a copy that never did", () => migratedSqlite(), [], "off"],
    ["--coach off", () => instanceDb(), ["--coach", "off"], "off"],
  ])("#211 saves the coach switch explicitly for %s", (_, make, flags, expected) => {
    const instance = make();
    instance.exec("DELETE FROM profile WHERE key = 'coach_enabled'");
    const { db, user } = imported({ instance, flags });
    expect(rows(db, "SELECT value FROM profile WHERE key = 'coach_enabled' AND user_id = ?", user)[0].value.split(":")[0]).toBe(expected);
  });

  // verify runs later than plan, so nothing the import writes may depend on the clock.
  it.each([
    ["has a saved coach choice", "UPDATE profile SET updated_at = '2030-01-01T00:00:00Z' WHERE key = 'coach_enabled'", "2030-01-01T00:00:00Z"],
    ["has none", "DELETE FROM profile WHERE key = 'coach_enabled'", "1970-01-01T00:00:00Z"],
  ])("#211 writes the same coach row every time when the instance %s", (_, sql, updated) => {
    const instance = instanceDb();
    instance.exec(sql);
    const { db, user } = imported({ instance });
    expect(rows(db, "SELECT updated_at FROM profile WHERE key = 'coach_enabled' AND user_id = ?", user)).toEqual([{ updated_at: updated }]);
  });

  it("#188 brings an export from before the shared database up to date first", () => {
    const old = new DatabaseSync(":memory:");
    const before = MIGRATIONS.filter((f) => f < "0023");
    for (const f of before) old.exec(readFileSync(join(import.meta.dirname, "..", "migrations", f), "utf8"));
    old.exec("INSERT INTO sessions (date, type, duration_min, rpe) VALUES ('2030-03-01', 'boulder', 30, 4)");
    const shared = sharedDb();
    expect(main(["plan", "--instance", "u2", "--export", write("old.sql", dump(old, before)), "--shared", write("shared.sql", dump(shared)), "--out", file("o.sql")], deps)).toBe(0);
    const db = loadDump(dump(shared));
    applyImport(db, readFileSync(file("o.sql"), "utf8"));
    expect(rows(db, "SELECT date, user_id FROM sessions WHERE date = '2030-03-01'")).toEqual([{ date: "2030-03-01", user_id: 3 }]);
  });

  it("#211 prints per-table counts, summed load and a checksum", () => {
    imported();
    expect(out()).toMatch(/sessions\s+2\b/);
    expect(out()).toContain("Training load: 460");
    expect(out()).toMatch(/Checksum: [0-9a-f]{64}/);
  });
});

describe("#188 refusals", () => {
  it("#211 refuses a second import of the same instance, in the tool and in the database", () => {
    const { db, sql, instance } = imported();
    const after = everything(db);
    expect(() => applyImport(db, sql)).toThrow(/_imports\.source/);
    expect(everything(db)).toEqual(after);
    expect(plan({ instance, shared: db, name: "again.sql" }).code).toBe(1);
    expect(out()).toMatch(/already imported/i);
    expect(existsSync(file("again.sql"))).toBe(false);
  });

  it("#211 refuses the same person under another instance id, also after they logged more", () => {
    const { db, instance } = imported();
    run(instance, "INSERT INTO sessions (date, type, duration_min, rpe, user_id) VALUES ('2030-04-01', 'other', 5, 5, 1)");
    expect(plan({ instance, shared: db, id: "u3", name: "again.sql" }).code).toBe(1);
    expect(out()).toMatch(/already holds/i);
  });

  it("#188 imports a second person after the first", () => {
    const { db } = imported();
    const second = migratedSqlite();
    fill(second, 1, 4);
    expect(plan({ instance: second, shared: db, id: "u3", name: "second.sql" }).code).toBe(0);
    applyImport(db, readFileSync(file("second.sql"), "utf8"));
    expect(rows(db, "SELECT source, user_id FROM _imports ORDER BY user_id")).toEqual([
      { source: "u2", user_id: 3 },
      { source: "u3", user_id: 4 },
    ]);
    expect(rows(db, "SELECT COUNT(*) AS n FROM sessions WHERE user_id = 4")).toEqual([{ n: 2 }]);
  });

  it.each([
    ["an instance id that is not u<number>", { id: "u2'; DROP TABLE users; --" }, /instance id/i],
    ["an export holding several users", { instance: sharedDb() }, /one user/i],
    ["a shared database behind on migrations", { shared: (() => ({ behind: true }))() }, /migrations/i],
  ])("#188 refuses %s and writes nothing", (_, options, message) => {
    if (options.shared?.behind) {
      const code = main(["plan", "--instance", "u2", "--export", write("i.sql", dump(instanceDb())), "--shared", write("s.sql", dump(sharedDb(), MIGRATIONS.slice(0, -1))), "--out", file("import.sql")], deps);
      expect(code).toBe(1);
    } else expect(plan(options).code).toBe(1);
    expect(out()).toMatch(message);
    expect(existsSync(file("import.sql"))).toBe(false);
  });

  it("#188 does not overwrite an earlier output file", () => {
    write("import.sql", "keep me");
    expect(plan().code).toBe(1);
    expect(readFileSync(file("import.sql"), "utf8")).toBe("keep me");
  });
});

describe("#211 verify", () => {
  const verify = (after, instance, shared) =>
    main(["verify", "--instance", "u2", "--export", write("v-instance.sql", dump(instance)), "--shared", write("after.sql", dump(after)), "--before", write("before.sql", dump(shared))], deps);

  it("#211 passes on the imported database", () => {
    const { db, instance, shared } = imported();
    lines = [];
    expect(verify(db, instance, shared)).toBe(0);
    expect(out()).toMatch(/Verified/);
  });

  it.each([
    ["a changed value", "UPDATE sessions SET rpe = 7 WHERE user_id = 3 AND type = 'boulder'", /sessions/],
    ["a lost row", "DELETE FROM coach_notes WHERE user_id = 3", /coach_notes/],
    ["a link moved to another row", "UPDATE injuries SET session_id = (SELECT MAX(id) FROM sessions WHERE user_id = 3) WHERE user_id = 3", /injuries/],
    ["another user's row changed", "UPDATE coach_notes SET text = 'changed' WHERE user_id = 1", /other users/i],
    // A database that did not roll a failed file back would keep these.
    ...["_import_checks", "_import_offsets", "_import_before"].map((t) => [`a leftover ${t} table`, `CREATE TABLE ${t} (x)`, new RegExp(t)]),
    ["another user deactivated", "UPDATE users SET active = 0 WHERE id = 2", /other users.*users/i],
    ["another user's token changed", "UPDATE users SET token_hash = 'made-up' WHERE id = 1", /other users.*users/i],
    ["the imported user deactivated", "UPDATE users SET active = 0 WHERE id = 3", /active/i],
  ])("#211 fails on %s", (_, sql, message) => {
    const { db, instance, shared } = imported();
    lines = [];
    db.exec(sql);
    expect(verify(db, instance, shared)).toBe(1);
    expect(out()).toMatch(message);
  });
});
