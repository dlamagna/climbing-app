// Migration 0025 (#210): users.is_owner, and the user loader. Made-up rows only.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { getUser, isOwnerUser } from "./users";

const dir = join(import.meta.dirname, "..", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const N = "0025_is_owner.sql";

function dbBeforeAndAfter() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const f of files.filter((f) => f < N)) db.exec(readFileSync(join(dir, f), "utf8"));
  return { db, apply: () => db.exec(readFileSync(join(dir, N), "utf8")) };
}
type Row = Record<string, unknown>;
const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Row[];

const MADE_UP = `
  INSERT INTO users (id, token_hash) VALUES (2, 'made-up-hash'), (3, NULL);
  INSERT INTO sessions (date, type, duration_min, rpe, client_id, user_id) VALUES ('2026-01-05', 'boulder', 60, 6, 'c1', 1), ('2026-01-05', 'boulder', 30, 4, 'c2', 2);
  INSERT INTO checkins (date, feeling, user_id) VALUES ('2026-01-05', 4, 1), ('2026-01-05', 3, 2);
`;

describe("0025_is_owner", () => {
  it("makes user 1 the owner and every other user a member, losing nothing", () => {
    const { db, apply } = dbBeforeAndAfter();
    db.exec(MADE_UP);
    const tables = rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name as string);
    const count = (t: string) => rows(db, `SELECT COUNT(*) AS n FROM "${t}"`)[0].n;
    const before = Object.fromEntries(tables.map((t) => [t, count(t)]));
    const usersBefore = rows(db, "SELECT id, token_hash, active FROM users ORDER BY id");
    apply();
    expect(rows(db, "SELECT id, is_owner FROM users ORDER BY id")).toEqual([
      { id: 1, is_owner: 1 },
      { id: 2, is_owner: 0 },
      { id: 3, is_owner: 0 },
    ]);
    expect(rows(db, "SELECT id, token_hash, active FROM users ORDER BY id")).toEqual(usersBefore);
    expect(Object.fromEntries(tables.map((t) => [t, count(t)]))).toEqual(before);
    expect(rows(db, "PRAGMA foreign_key_check")).toEqual([]);
  });

  it("defaults new users to members and rejects values other than 0 and 1", () => {
    const { db, apply } = dbBeforeAndAfter();
    apply();
    db.exec("INSERT INTO users (id) VALUES (9)");
    expect(rows(db, "SELECT is_owner FROM users WHERE id = 9")).toEqual([{ is_owner: 0 }]);
    expect(() => db.exec("UPDATE users SET is_owner = 2 WHERE id = 9")).toThrow();
  });
});

// A D1-shaped wrapper over node:sqlite, enough for getUser.
const d1 = (db: DatabaseSync) =>
  ({
    prepare: (sql: string) => ({
      bind: (...p: (string | number)[]) => ({ first: async () => db.prepare(sql).get(...p) ?? null }),
    }),
  }) as unknown as D1Database;

describe("getUser / isOwnerUser", () => {
  it("loads the role from the users table", async () => {
    const { db, apply } = dbBeforeAndAfter();
    db.exec(MADE_UP);
    apply();
    db.exec("UPDATE users SET active = 0 WHERE id = 3");
    expect(await getUser(d1(db), 1)).toEqual({ id: 1, isOwner: true, active: true });
    expect(await getUser(d1(db), 2)).toEqual({ id: 2, isOwner: false, active: true });
    expect(await getUser(d1(db), 3)).toEqual({ id: 3, isOwner: false, active: false });
    expect(await getUser(d1(db), 99)).toBeNull();
  });

  it("treats a missing user as not the owner", () => {
    expect(isOwnerUser({ isOwner: true })).toBe(true);
    expect(isOwnerUser({ isOwner: false })).toBe(false);
    expect(isOwnerUser(null)).toBe(false);
    expect(isOwnerUser(undefined)).toBe(false);
  });
});
