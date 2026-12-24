// Structural guard (#192): after every migration, no table or unique key lets two users' rows meet. A new table or
// unique index that leaves user_id out fails here.
import { describe, expect, it } from "vitest";
import { isUserTable } from "./export";
import { SCOPED_TABLES } from "./scoped";
import { migratedSqlite } from "./testkit";

// Unique keys that may leave user_id out: they start with the id of a parent row, which belongs to one user, so two
// users can only meet if one links to the other's row (refused by the routes, worker/routesTwoUsers.test.ts).
const PARENT_KEYS = new Set(["benchmarks(session_id,name)", "injury_updates(injury_id,date)"]);
// users is the list of users itself.
const WITHOUT_USER = new Set(["users"]);

type Row = Record<string, any>;
const db = migratedSqlite();
const all = (sql: string) => db.prepare(sql).all() as Row[];
const tables = all("SELECT name FROM sqlite_master WHERE type = 'table'")
  .map((r) => r.name as string)
  .filter((t) => isUserTable(t) || t.startsWith("_"))
  .filter((t) => !t.startsWith("sqlite_"));

// The columns of each unique index and primary key. A single INTEGER PRIMARY KEY is a surrogate id (the rowid).
function uniqueKeys(table: string): string[][] {
  const columns = all(`PRAGMA table_info("${table}")`);
  const pk = columns.filter((c) => c.pk).sort((a, b) => a.pk - b.pk);
  const surrogate = pk.length === 1 && pk[0].name === "id" && /^integer$/i.test(pk[0].type);
  const keys = all(`PRAGMA index_list("${table}")`)
    .filter((i) => i.unique && !(surrogate && i.origin === "pk"))
    .map((i) => all(`PRAGMA index_info("${i.name}")`).map((c) => c.name as string));
  return keys;
}

describe("schema guard", () => {
  it("every table has a NOT NULL user_id, except the users table", () => {
    const missing = tables.filter((t) => !WITHOUT_USER.has(t) && !all(`PRAGMA table_info("${t}")`).some((c) => c.name === "user_id" && c.notnull));
    expect(missing).toEqual([]);
  });

  it("every unique index and natural primary key includes user_id", () => {
    const bad = tables
      .filter((t) => !WITHOUT_USER.has(t))
      .flatMap((t) => uniqueKeys(t).filter((k) => !k.includes("user_id")).map((k) => `${t}(${k.join(",")})`))
      .filter((k) => !PARENT_KEYS.has(k));
    expect(bad).toEqual([]);
  });

  it("every table with a user_id is reachable through the scoped handle", () => {
    expect(tables.filter((t) => !WITHOUT_USER.has(t)).sort()).toEqual([...SCOPED_TABLES].sort());
  });

  it("the guard sees unique keys (it is not matching nothing)", () => {
    expect(uniqueKeys("checkins")).toContainEqual(["user_id", "date"]);
    expect(uniqueKeys("injury_updates")).toContainEqual(["injury_id", "date"]);
    expect(uniqueKeys("sessions")).toContainEqual(["user_id", "client_id"]);
  });
});
