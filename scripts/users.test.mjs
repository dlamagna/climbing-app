// #187, #212: commands to add, deactivate, export and delete users of the shared database. wrangler is replaced by
// a fake that runs the SQL on an in-memory SQLite with every migration applied. Made-up data only.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isUserTable } from "../worker/export";
import { SCOPED_TABLES } from "../worker/scoped";
import { APP_TOKEN, addUser, migratedSqlite, polyfillTimingSafeEqual, testApp } from "../worker/testkit";
import { DEFAULT_PRESETS, USER_TABLES, main, realDeps } from "./users.mjs";

const URL_ = "https://climb.example";
const sha = (t) => createHash("sha256").update(t).digest("hex");
const repo = resolve(fileURLToPath(import.meta.url), "../..");

let root, app, db, calls, lines, tokens, failOn;
let clock = 0;

beforeAll(polyfillTimingSafeEqual);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "users-"));
  app = testApp();
  db = app.sqlite;
  calls = [];
  lines = [];
  tokens = 0;
  failOn = () => false;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

// Splits a script on ";" outside string literals.
const statements = (sql) => sql.match(/(?:'(?:[^']|'')*'|[^;'])+/g).map((s) => s.trim()).filter(Boolean);

// Like `wrangler d1 execute --json --command`: one result per statement, all or nothing.
function run(command, args) {
  calls.push({ command, args });
  const sql = args[args.indexOf("--command") + 1];
  if (failOn(sql)) return { status: 1, stdout: "", stderr: "boom [code: 10001]" };
  db.exec("BEGIN");
  try {
    const out = statements(sql).map((s) => ({ results: db.prepare(s).all(), success: true }));
    db.exec("COMMIT");
    return { status: 0, stdout: JSON.stringify(out), stderr: "" };
  } catch (e) {
    db.exec("ROLLBACK");
    return { status: 1, stdout: "", stderr: String(e) };
  }
}

const cli = (argv, { env = {}, ask = async () => null } = {}) =>
  main(argv, {
    root,
    env,
    run,
    ask,
    log: (l) => lines.push(l),
    error: (l) => lines.push(l),
    token: () => `fake-token-${++tokens}`,
    now: () => new Date(Date.UTC(2026, 0, 2, 3, 4, 5) + ++clock),
  });

const out = () => lines.join("\n");
// The status of a request with a connector token.
const connector = async (token) =>
  (await app.send("POST", "/mcp", { token, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status;
const all = (sql, ...p) => db.prepare(sql).all(...p);
const userRow = (id) => all("SELECT * FROM users WHERE id = ?", id)[0];
const add = async () => {
  const before = tokens;
  expect(await cli(["add", "--url", URL_])).toBe(0);
  return { id: all("SELECT MAX(id) AS id FROM users")[0].id, app: `fake-token-${before + 1}`, mcp: `fake-token-${before + 2}` };
};
const tablesWithUserId = () =>
  all("SELECT name FROM sqlite_master WHERE type = 'table'")
    .map((r) => r.name)
    .filter((t) => !t.startsWith("sqlite_") && all(`PRAGMA table_info("${t}")`).some((c) => c.name === "user_id"));
const countOf = (table, id) => all(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`, id)[0].n;
const exportsIn = () => readdirSync(join(root, ".users", "exports"));
const readExport = (ext) => readFileSync(join(root, ".users", "exports", exportsIn().find((f) => f.endsWith(ext))), "utf8");

// One made-up row in every table that has a user_id, for user `id`, tagged so tests can find it.
function fill(id, tag) {
  const ins = (sql, ...p) => Number(db.prepare(sql).run(...p).lastInsertRowid);
  ins("INSERT INTO profile (key, value, user_id) VALUES ('goal', ?, ?)", tag, id);
  ins("INSERT INTO checkins (date, note, user_id) VALUES ('2026-01-01', ?, ?)", tag, id);
  const plan = ins("INSERT INTO plan (date, title, user_id) VALUES ('2026-01-01', ?, ?)", tag, id);
  const session = ins("INSERT INTO sessions (date, type, duration_min, rpe, notes, plan_id, user_id) VALUES ('2026-01-01', 'other', 1, 1, ?, ?, ?)", tag, plan, id);
  ins("INSERT INTO hang_logs (date, preset, on_s, off_s, reps, sets, set_rest_s, completed_reps, user_id) VALUES ('2026-01-01', ?, 1, 1, 1, 1, 0, 1, ?)", tag, id);
  ins("INSERT INTO timer_presets (name, prep_s, on_s, off_s, reps, sets, set_rest_s, user_id) VALUES (?, 1, 1, 1, 1, 1, 0, ?)", tag, id);
  const injury = ins("INSERT INTO injuries (body_part, started_on, session_id, user_id) VALUES (?, '2026-01-01', ?, ?)", tag, session, id);
  ins("INSERT INTO injury_updates (injury_id, date, pain, user_id) VALUES (?, '2026-01-01', 1, ?)", injury, id);
  ins("INSERT INTO benchmarks (date, name, value, session_id, user_id) VALUES ('2026-01-01', ?, '1', ?, ?)", tag, session, id);
  ins("INSERT INTO coach_notes (date, text, user_id) VALUES ('2026-01-01', ?, ?)", tag, id);
  const coachRun = ins("INSERT INTO coach_runs (outcome, seen_through, summary, user_id) VALUES ('no_change', '2026-01-01T00:00:00Z', ?, ?)", tag, id);
  ins("INSERT INTO coach_questions (question, run_id, user_id) VALUES (?, ?, ?)", tag, coachRun, id);
  ins("INSERT INTO climber_notes (text, user_id) VALUES (?, ?)", tag, id);
  ins("INSERT INTO app_feedback (text, user_id) VALUES (?, ?)", tag, id);
  ins("INSERT INTO connector_use (id, user_id) VALUES (1, ?)", id);
  ins("INSERT INTO routine_starts (routine, started_by, status, user_id) VALUES ('review', 'app', 'started', ?)", id);
  ins("INSERT INTO _routine_secrets (routine, url, token, user_id) VALUES ('review', 'https://routine.example', ?, ?)", `secret-${tag}`, id);
  ins("INSERT INTO gym_colors (outdoor, gym_key, slot, user_id) VALUES (0, ?, 0, ?)", tag, id);
}
// Feedback a member sent: kept in the owner's rows (worker/sharedFeedback.ts).
const memberFeedback = (id, text) =>
  db.prepare("INSERT INTO app_feedback (text, status, source_instance, source_name, user_id) VALUES (?, 'waiting_approval', ?, ?, 1)").run(text, `user:${id}`, `Member ${id}`);

describe("#187 adding a user", () => {
  it("#187 prints the setup link and connector URL once and stores only hashes", async () => {
    const u = await add();
    expect(u.id).toBe(2);
    expect(out()).toContain(`${URL_}/#setup=${u.app}`);
    expect(out()).toContain(`${URL_}/mcp/${u.mcp}`);
    expect(out().split(u.app)).toHaveLength(2);
    expect(out().split(u.mcp)).toHaveLength(2);
    expect(userRow(2)).toMatchObject({ token_hash: sha(u.app), mcp_token_hash: sha(u.mcp), is_owner: 0, active: 1 });
    // neither the database nor wrangler's arguments ever hold a token
    expect(JSON.stringify(calls)).not.toContain("fake-token");
    expect(() => statSync(join(root, ".users"))).toThrow();
  });

  it("#187 the new user can sign in to the app at once, and sees nothing of the owner's", async () => {
    fill(1, "owner-row");
    const u = await add();
    const res = await app.send("GET", "/api/export", { token: u.app });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body.tables)).not.toContain("owner-row");
  });

  it("#187 needs the app's URL before anything is created", async () => {
    expect(await cli(["add"])).toBe(1);
    expect(await cli(["add", "--url", "climb.example"])).toBe(1);
    expect(await cli(["add", "--url", "http://climb.example"])).toBe(1);
    expect(calls).toEqual([]);
    expect(await cli(["add"], { env: { CLIMBING_URL: `${URL_}/` } })).toBe(0);
    expect(out()).toContain(`${URL_}/#setup=`);
  });

  it("#187 adds nothing and prints no token when the database refuses", async () => {
    failOn = () => true;
    expect(await cli(["add", "--url", URL_])).toBe(1);
    expect(all("SELECT id FROM users")).toEqual([{ id: 1 }]);
    expect(out()).not.toContain("fake-token");
  });

  it("#187 never runs in CI, where logs are public", async () => {
    for (const argv of [["add", "--url", URL_], ["list"], ["export", "2"], ["delete", "2", "--confirm", "2"]]) {
      expect(await cli(argv, { env: { CI: "1" } })).toBe(1);
    }
    expect(calls).toEqual([]);
  });

  it("#187 uses the remote database unless --local is given", async () => {
    await cli(["list"]);
    await cli(["list", "--local"]);
    expect(calls[0].args).toContain("--remote");
    expect(calls[1].args).toContain("--local");
    expect(calls[1].args).not.toContain("--remote");
  });
});

describe("#212 default timer presets", () => {
  const presets = (id) =>
    all(`SELECT name, prep_s, on_s, off_s, reps, sets, set_rest_s, edge_mm, grip, added_kg, notes, sort FROM timer_presets WHERE user_id = ? ORDER BY sort`, id);

  it("#212 the shared definition is what the migrations seed for the owner", () => {
    expect(DEFAULT_PRESETS.map((p) => ({ ...p }))).toEqual(presets(1));
  });

  it("#212 a new user gets them all, as their own rows", async () => {
    const u = await add();
    expect(presets(u.id)).toEqual(presets(1));
  });

  it("#212 leaves existing users' edited and deleted presets alone, and two users' same names apart", async () => {
    db.exec("UPDATE timer_presets SET on_s = 99 WHERE name = 'Warm-up' AND user_id = 1");
    db.exec("DELETE FROM timer_presets WHERE name = 'Repeaters' AND user_id = 1");
    const owner = presets(1);
    const a = await add();
    db.prepare("UPDATE timer_presets SET on_s = 42 WHERE name = 'Warm-up' AND user_id = ?").run(a.id);
    const b = await add();
    expect(presets(1)).toEqual(owner);
    expect(presets(a.id).find((p) => p.name === "Warm-up").on_s).toBe(42);
    expect(presets(b.id).find((p) => p.name === "Warm-up").on_s).toBe(10);
    expect(presets(b.id)).toHaveLength(8);
  });

  it("#212 a later migration that seeds presets does it per user", () => {
    const dir = join(repo, "migrations");
    const global = readdirSync(dir)
      .filter((f) => f.endsWith(".sql") && f > "0013_more_presets.sql")
      .filter((f) => {
        const sql = readFileSync(join(dir, f), "utf8").replace(/--.*$/gm, "");
        return sql.split(";").some((s) => /insert\s+(or\s+\w+\s+)?into\s+timer_presets/i.test(s) && !/\buser_id\b/i.test(s));
      });
    expect(global).toEqual([]);
  });
});

describe("#187 list, deactivate, reactivate, rotate", () => {
  it("#187 lists users without any token or hash", async () => {
    const u = await add();
    lines.length = 0;
    expect(await cli(["list"])).toBe(0);
    expect(out()).toMatch(/^1\s+owner\s+active/m);
    expect(out()).toMatch(new RegExp(`^${u.id}\\s+member\\s+active`, "m"));
    expect(out()).not.toContain(sha(u.app));
    expect(out()).not.toContain("fake-token");
  });

  it("#187 deactivating refuses the user's tokens, reactivating restores them", async () => {
    const u = await add();
    expect(await cli(["deactivate", String(u.id)])).toBe(0);
    expect((await app.send("GET", "/api/profile", { token: u.app })).status).toBe(401);
    expect(await connector(u.mcp)).toBe(401);
    expect(await cli(["reactivate", String(u.id)])).toBe(0);
    expect((await app.send("GET", "/api/profile", { token: u.app })).status).toBe(200);
  });

  it("#187 rotating stops the old tokens and prints the new links once", async () => {
    const u = await add();
    lines.length = 0;
    expect(await cli(["rotate", String(u.id), "--url", URL_])).toBe(0);
    expect(out()).toContain(`${URL_}/#setup=fake-token-3`);
    expect(out()).toContain(`${URL_}/mcp/fake-token-4`);
    expect((await app.send("GET", "/api/profile", { token: u.app })).status).toBe(401);
    expect((await app.send("GET", "/api/profile", { token: "fake-token-3" })).status).toBe(200);
    expect(userRow(u.id).mcp_token_hash).toBe(sha("fake-token-4"));
  });

  it("#187 never deactivates, rotates or deletes the owner", async () => {
    fill(1, "owner-row");
    const before = userRow(1);
    for (const argv of [["deactivate", "1"], ["rotate", "1", "--url", URL_], ["delete", "1", "--confirm", "1"]]) {
      expect(await cli(argv)).toBe(1);
    }
    expect(userRow(1)).toEqual(before);
    expect(countOf("sessions", 1)).toBe(1);
    expect((await app.send("GET", "/api/profile", { token: APP_TOKEN })).status).toBe(200);
  });

  it("#187 refuses bad or unknown ids, and nothing but digits reaches the database", async () => {
    for (const id of ["0", "-2", "2;DROP TABLE users", "u2", "2.5", "", "01"]) expect(await cli(["deactivate", id])).toBe(1);
    expect(calls).toEqual([]);
    expect(await cli(["deactivate", "9"])).toBe(1);
    expect(all("SELECT id FROM users")).toHaveLength(1);
  });
});

describe("#187 export", () => {
  it("#187 lists every table with a user_id for export and deletion", () => {
    expect([...USER_TABLES].sort()).toEqual(tablesWithUserId().sort());
    expect([...USER_TABLES].sort()).toEqual([...SCOPED_TABLES].sort());
  });

  it("#187 exports one user's rows as JSON, with their feedback and without secrets", async () => {
    const a = await add();
    const b = await add();
    fill(a.id, "row-of-a");
    fill(b.id, "row-of-b");
    fill(1, "row-of-owner");
    memberFeedback(a.id, "feedback-of-a");
    memberFeedback(b.id, "feedback-of-b");
    expect(await cli(["export", String(a.id)])).toBe(0);
    const text = readExport(".json");
    const file = JSON.parse(text);
    expect(file.user).toMatchObject({ id: a.id, active: 1 });
    expect(Object.keys(file.tables).sort()).toEqual([...USER_TABLES].filter(isUserTable).sort());
    expect(file.tables.app_feedback.map((r) => r.text).sort()).toEqual(["feedback-of-a", "row-of-a"]);
    for (const [table, rows] of Object.entries(file.tables)) expect(rows.length, table).toBeGreaterThan(0);
    for (const other of ["row-of-b", "row-of-owner", "feedback-of-b", "secret-", sha(a.app), "fake-token"]) expect(text).not.toContain(other);
    expect(statSync(join(root, ".users", "exports", exportsIn()[0])).mode & 0o777).toBe(0o600);
    expect(out()).not.toContain("row-of-a");
  });

  it("#187 the owner's export leaves members' feedback out", async () => {
    const a = await add();
    fill(1, "row-of-owner");
    memberFeedback(a.id, "feedback-of-a");
    expect(await cli(["export", "1"])).toBe(0);
    const text = readExport(".json");
    expect(text).toContain("row-of-owner");
    expect(text).not.toContain("feedback-of-a");
  });

  it("#187 the SQL export puts the rows back, quotes and all", async () => {
    const a = await add();
    fill(a.id, "it's; a 'tag'");
    memberFeedback(a.id, "feedback-of-a");
    const rows = () => USER_TABLES.filter(isUserTable).map((t) => all(`SELECT * FROM ${t} WHERE user_id = ? OR (user_id = 1 AND ${t === "app_feedback" ? `source_instance = 'user:${a.id}'` : "0"}) ORDER BY rowid`, a.id));
    const before = rows();
    expect(await cli(["export", String(a.id), "--format", "sql"])).toBe(0);
    const sql = readExport(".sql");
    expect(await cli(["delete", String(a.id), "--confirm", String(a.id)])).toBe(0);
    db.exec(sql);
    expect(rows()).toEqual(before);
    expect(all("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("#187 refuses when the database has a table it does not know, rather than leave it out", async () => {
    const a = await add();
    db.exec("CREATE TABLE something_new (user_id INTEGER NOT NULL)");
    expect(await cli(["export", String(a.id)])).toBe(1);
    expect(await cli(["delete", String(a.id), "--confirm", String(a.id)])).toBe(1);
    expect(out()).toContain("something_new");
    expect(userRow(a.id).active).toBe(1);
  });
});

describe("#187 delete", () => {
  it("#187 removes every row of the user in every table with a user_id, and only theirs", async () => {
    const a = await add();
    const b = await add();
    fill(a.id, "row-of-a");
    fill(b.id, "row-of-b");
    fill(1, "row-of-owner");
    memberFeedback(a.id, "feedback-of-a");
    memberFeedback(b.id, "feedback-of-b");
    const others = () => tablesWithUserId().map((t) => [t, countOf(t, b.id), countOf(t, 1)]);
    const before = others().map(([t, n, owner]) => [t, n, t === "app_feedback" ? owner - 1 : owner]);
    expect(await cli(["delete", String(a.id), "--confirm", String(a.id)])).toBe(0);
    for (const t of tablesWithUserId()) expect(countOf(t, a.id), t).toBe(0);
    expect(others()).toEqual(before);
    expect(all("SELECT text FROM app_feedback WHERE source_instance = ?", `user:${a.id}`)).toEqual([]);
    expect(readExport(".json")).toContain("feedback-of-a");
    expect((await app.send("GET", "/api/profile", { token: a.app })).status).toBe(401);
    expect(await connector(a.mcp)).toBe(401);
  });

  it("#187 never gives a deleted user's id to a new one, and a deleted user stays deleted", async () => {
    const a = await add();
    expect(await cli(["delete", String(a.id), "--confirm", String(a.id)])).toBe(0);
    const b = await add();
    expect(b.id).toBeGreaterThan(a.id);
    for (const argv of [["reactivate", String(a.id)], ["rotate", String(a.id), "--url", URL_], ["deactivate", String(a.id)]]) {
      expect(await cli(argv)).toBe(1);
    }
    expect(userRow(a.id).active).toBe(0);
    lines.length = 0;
    await cli(["list"]);
    expect(out()).toMatch(new RegExp(`^${a.id}\\s+member\\s+deleted`, "m"));
  });

  it("#187 asks for the id and deletes nothing without it", async () => {
    const a = await add();
    fill(a.id, "row-of-a");
    for (const answer of [null, "", "yes", "1"]) {
      expect(await cli(["delete", String(a.id)], { ask: async () => answer })).toBe(1);
    }
    expect(await cli(["delete", String(a.id), "--confirm", "3"])).toBe(1);
    expect(countOf("sessions", a.id)).toBe(1);
    expect(userRow(a.id).active).toBe(1);
    expect(await cli(["delete", String(a.id)], { ask: async () => String(a.id) })).toBe(0);
    expect(countOf("sessions", a.id)).toBe(0);
  });

  it("#187 a delete that fails part way changes nothing", async () => {
    const a = await add();
    fill(a.id, "row-of-a");
    memberFeedback(a.id, "feedback-of-a");
    // sessions is deleted late in the batch, after the users row, the feedback and most tables.
    db.exec("CREATE TRIGGER refuse BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'no'); END");
    const state = () => [userRow(a.id), ...tablesWithUserId().map((t) => all(`SELECT * FROM ${t} ORDER BY rowid`))];
    const before = state();
    expect(await cli(["delete", String(a.id), "--confirm", String(a.id)])).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).not.toContain("is deleted");
  });

  it("#187 deletes nothing when the export fails", async () => {
    const a = await add();
    fill(a.id, "row-of-a");
    failOn = (sql) => /FROM sessions/.test(sql);
    expect(await cli(["delete", String(a.id), "--confirm", String(a.id)])).toBe(1);
    expect(countOf("sessions", a.id)).toBe(1);
    expect(userRow(a.id).active).toBe(1);
  });
});

// scripts/import-instance.mjs creates _imports on the first import: no migration has it (#188).
describe("#188 a database that has had an import", () => {
  const imported = (...ids) => {
    db.exec("CREATE TABLE _imports (source TEXT PRIMARY KEY, user_id INTEGER NOT NULL, imported_at TEXT)");
    for (const id of ids) db.prepare("INSERT INTO _imports (source, user_id) VALUES (?, ?)").run(`u${id}`, id);
  };

  it("#188 exports a user, leaving the import bookkeeping out", async () => {
    const a = await add();
    imported(a.id);
    for (const format of ["json", "sql"]) {
      expect(await cli(["export", String(a.id), "--format", format])).toBe(0);
      expect(readExport(`.${format}`)).not.toContain("_imports");
    }
    expect(await cli(["export", "1"])).toBe(0);
  });

  it("#188 deleting a user removes their import record, so the instance can be imported again", async () => {
    const a = await add();
    const b = await add();
    imported(a.id, b.id);
    expect(await cli(["delete", String(a.id), "--confirm", String(a.id)])).toBe(0);
    expect(all("SELECT user_id FROM _imports")).toEqual([{ user_id: b.id }]);
  });

  it("#188 deletes a user where nothing was ever imported, without creating the table", async () => {
    const a = await add();
    expect(await cli(["delete", String(a.id), "--confirm", String(a.id)])).toBe(0);
    expect(all("SELECT name FROM sqlite_master WHERE name = '_imports'")).toEqual([]);
  });
});

describe("#187 running wrangler", () => {
  // wrangler's debug log would keep a second copy of everything a query returns.
  it("#187 turns wrangler's log file off", () => {
    const spawned = [];
    const deps = realDeps((file, args, options) => (spawned.push(options), { status: 0, stdout: "[]", stderr: "" }));
    deps.run("wrangler", ["d1", "execute", "DB"]);
    expect(spawned[0].env.WRANGLER_WRITE_LOGS).toBe("false");
    expect(spawned[0].env.PATH).toBe(process.env.PATH);
  });
});

describe("#187 users set up by other means", () => {
  it("#187 works on a member without tokens", async () => {
    addUser(db, 7);
    db.exec("UPDATE users SET token_hash = NULL, mcp_token_hash = NULL WHERE id = 7");
    expect(await cli(["list"])).toBe(0);
    expect(out()).toMatch(/^7\s+member\s+active/m);
    expect(await cli(["delete", "7", "--confirm", "7"])).toBe(0);
  });
});
