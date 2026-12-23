// The main safety net for the scoped handle (#182): a corpus of every SQL string the worker source prepares today
// (pulled out of worker/*.ts mechanically) plus the hostile statements from review, each run as user A against a
// database where users A and B both have a row in every table. Whatever the statement, it must either be refused
// when prepared, or leave every other user's rows exactly as they were and return none of their data.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkinUpsertSql, CHECKIN_COLUMNS } from "./checkins";
import { SCOPED_TABLES, scopeSql } from "./scoped";
import { HOSTILE_ALLOWED, REJECTED } from "./scopedHostile";
import { twoUsers } from "./testkit";

type Row = Record<string, unknown>;
const AMARK = "amark";
const BMARK = "bmark";

// Every string literal in the worker sources that reads like a statement. ${...} interpolations become 1.
function corpusFromSource(): string[] {
  const dir = import.meta.dirname;
  const found = new Set<string>();
  const lit = /`((?:\\.|[^`\\])*)`|"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'/g;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !/^(testkit|scoped.*)\.ts$/.test(f))) {
    for (const m of readFileSync(join(dir, f), "utf8").matchAll(lit)) {
      const text = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\$\{[^}]*\}/g, "1").replace(/\\n/g, "\n").trim();
      if (/^(select|insert|update|delete|with)\s/i.test(text) && /\b(from|into|update|set)\b/i.test(text)) found.add(text);
    }
  }
  return [...found];
}

// A row for every scoped table, per user, using made-up values: text columns carry a mark so a leak is visible.
function seed(sqlite: import("node:sqlite").DatabaseSync, userId: number, mark: string) {
  sqlite.exec("PRAGMA foreign_keys = OFF");
  for (const t of SCOPED_TABLES) {
    const info = sqlite.prepare(`PRAGMA table_info("${t}")`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[];
    const rowidKey = info.filter((c) => c.pk).length === 1 && info.some((c) => c.pk && c.name === "id");
    const cols = info.filter((c) => c.name !== "user_id" && !(rowidKey && c.name === "id") && c.notnull && c.dflt_value === null);
    const names = ["user_id", ...cols.map((c) => c.name)];
    const vals = [userId, ...cols.map((c) => (/int/i.test(c.type) ? 1 : /real|floa|doub/i.test(c.type) ? 1.5 : mark))];
    try {
      sqlite.prepare(`INSERT INTO "${t}" (${names.map((n) => `"${n}"`).join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...(vals as never[]));
    } catch (e) {
      throw new Error(`seed ${t}: ${(e as Error).message}`);
    }
    if (t === "injury_updates") sqlite.prepare("UPDATE injury_updates SET injury_id = (SELECT id FROM injuries WHERE user_id = ?) WHERE user_id = ?").run(userId, userId);
    // text columns that are nullable carry the mark too, so a leaked row is visible whatever the query selects
    for (const c of sqlite.prepare(`PRAGMA table_info("${t}")`).all() as { name: string; type: string; pk: number }[]) {
      if (/char|text|clob/i.test(c.type) && !c.pk && c.name !== "user_id") {
        try {
          sqlite.prepare(`UPDATE "${t}" SET "${c.name}" = ? WHERE user_id = ?`).run(mark, userId);
        } catch {
          /* a CHECK on this column: leave the made-up default */
        }
      }
    }
  }
  sqlite.exec("PRAGMA foreign_keys = ON");
}

// One entry per table, so a failure names the table instead of printing every row.
const others = (sqlite: import("node:sqlite").DatabaseSync, userId: number) =>
  Object.fromEntries(SCOPED_TABLES.map((t) => [t, JSON.stringify(sqlite.prepare(`SELECT * FROM "${t}" WHERE user_id != ? ORDER BY rowid`).all(userId))]));

// Statements built at run time: the check-in upsert (it names user_id today, so the handle refuses it until it is converted).
const fixed = [checkinUpsertSql("2030-01-01", { [CHECKIN_COLUMNS[0]]: 1 }).sql];

describe("scoped handle: differential run", () => {
  const corpus = [...corpusFromSource(), ...fixed];
  const t = twoUsers();
  seed(t.sqlite, t.idA, AMARK);
  seed(t.sqlite, t.idB, BMARK);
  seed(t.sqlite, 1, "owner");
  const before = others(t.sqlite, t.idA);
  // The same database with nobody else's rows (same ids for A): a scoped statement cannot tell the difference.
  const solo = twoUsers();
  seed(solo.sqlite, solo.idA, AMARK);
  const outcome = async (db: ReturnType<typeof twoUsers>, sql: string, params: unknown[]) => {
    db.sqlite.exec("SAVEPOINT diff");
    try {
      const res = await db.a.prepare(sql).bind(...params).all();
      return { results: res.results, changes: res.meta?.changes ?? 0 };
    } catch (e) {
      return { error: (e as Error).message.replace(/\d+/g, "N") };
    } finally {
      db.sqlite.exec("ROLLBACK TO diff; RELEASE diff");
    }
  };

  async function runAsA(sql: string): Promise<{ refused: boolean; ran: boolean }> {
    let rewritten: string;
    try {
      rewritten = scopeSql(sql, t.idA);
    } catch {
      return { refused: true, ran: false };
    }
    const params = Array(Math.max(...[...rewritten.matchAll(/\?(\d+)?/g)].map((m) => (m[1] ? Number(m[1]) : 0)), (rewritten.match(/\?(?!\d)/g) ?? []).length)).fill(1);
    // Second check: boolean and count leaks. Another user's rows existing or not must not change anything the statement
    // returns or counts. (Ids of inserted rows are global, so inserts compare their change count only.)
    const first = await outcome(t, sql, params);
    const second = await outcome(solo, sql, params);
    const isInsert = /^\s*insert\b/i.test(sql);
    const view = (o: Record<string, unknown>) => JSON.stringify(isInsert ? { changes: o.changes, error: o.error } : o);
    expect(view(first), `result depends on other users' rows: ${sql}`).toBe(view(second));
    t.sqlite.exec("SAVEPOINT diff");
    let ran = false;
    try {
      const res = await t.a.prepare(sql).bind(...params).all();
      ran = true;
      const seen = JSON.stringify(res.results);
      expect(seen, `rows of another user returned by: ${sql}`).not.toContain(BMARK);
      expect(seen, `rows of the owner returned by: ${sql}`).not.toContain("owner");
    } catch (e) {
      if (/rows of (another|the)/.test((e as Error).message) || (e as Error).name === "AssertionError") throw e;
      /* a constraint or a syntax error from SQLite: nothing was written */
    }
    const after = others(t.sqlite, t.idA);
    const changed = SCOPED_TABLES.filter((tb) => after[tb] !== before[tb]);
    t.sqlite.exec("ROLLBACK TO diff; RELEASE diff");
    expect(changed, `another user's rows changed by: ${sql}`).toEqual([]);
    return { refused: false, ran };
  }

  it("the comparison itself notices a statement that can see other users (unscoped)", async () => {
    const all = (db: ReturnType<typeof twoUsers>) => db.sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").all();
    expect(JSON.stringify(all(t))).not.toBe(JSON.stringify(all(solo)));
  });

  it("the seed gave every user table a row for each user", () => {
    for (const tb of SCOPED_TABLES) {
      expect(t.countFor(tb, t.idA), tb).toBeGreaterThan(0);
      expect(t.countFor(tb, t.idB), tb).toBeGreaterThan(0);
    }
  });

  it("every statement the worker prepares today is refused or stays inside user A", async () => {
    let ran = 0;
    for (const sql of corpus) {
      const r = await runAsA(sql);
      if (r.ran) ran++;
      if (process.env.SCOPED_REPORT) console.log(r.refused ? "REFUSED" : r.ran ? "RAN" : "ERR", sql.replace(/\s+/g, " ").slice(0, 150));
    }
    // The corpus is real: a meaningful share of it must actually execute, or this test proves nothing.
    expect(corpus.length).toBeGreaterThan(80);
    expect(ran).toBeGreaterThan(40);
  });

  it("the hostile statements from review are refused when prepared", async () => {
    for (const [sql] of REJECTED) {
      const r = await runAsA(sql);
      expect(r.refused, sql).toBe(true);
    }
  });

  it("hostile statements that may run only ever touch user A", async () => {
    let ran = 0;
    for (const sql of HOSTILE_ALLOWED) {
      const r = await runAsA(sql);
      expect(r.refused, `should be accepted: ${sql}`).toBe(false);
      if (r.ran) ran++;
    }
    expect(ran).toBeGreaterThan(HOSTILE_ALLOWED.length / 2);
  });
});
