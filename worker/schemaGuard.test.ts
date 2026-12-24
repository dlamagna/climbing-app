// Structural guard (#192): after every migration, no table or unique key lets two users' rows meet. A new table or
// unique index that leaves user_id out fails here.
import { describe, expect, it } from "vitest";
import { isUserTable } from "./export";
import { SCOPED_TABLES } from "./scoped";
import { migratedSqlite } from "./testkit";

// Unique keys that may leave user_id out: they start with the id of a parent row, which belongs to one user, so two
// users can only meet if one links to the other's row. The checks that refuse such a link are still to come (#192 item 4).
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

// The columns of each unique index and primary key. A single INTEGER `id` primary key is a surrogate id, unless a
// CHECK pins it to one value (a singleton row). Any other single INTEGER primary key is a natural key: it is the
// rowid, so index_list does not list it.
function uniqueKeys(table: string): string[][] {
  const columns = all(`PRAGMA table_info("${table}")`);
  const pk = columns.filter((c) => c.pk).sort((a, b) => a.pk - b.pk);
  const integer = pk.length === 1 && /^integer$/i.test(pk[0].type);
  const sql = all(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '${table}'`)[0].sql as string;
  const surrogate = integer && pk[0].name === "id" && !/\bcheck\s*\(\s*["`[]?id\b["`\]]?\s*=/i.test(sql);
  const indexes = all(`PRAGMA index_list("${table}")`);
  const keys = indexes
    .filter((i) => i.unique && !(surrogate && i.origin === "pk"))
    .map((i) => all(`PRAGMA index_info("${i.name}")`).map((c) => c.name as string));
  if (integer && !surrogate && !indexes.some((i) => i.origin === "pk")) keys.push([pk[0].name]);
  return keys;
}

const hasUserIndex = (table: string) =>
  all(`PRAGMA index_list("${table}")`).some((i) => all(`PRAGMA index_info("${i.name}")`)[0]?.name === "user_id");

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

  // Rows read are a daily limit all users share: without such an index a read scans every user's rows.
  it("#192 every table with a user_id has an index or primary key starting with it", () => {
    expect(tables.filter((t) => !WITHOUT_USER.has(t) && !hasUserIndex(t))).toEqual([]);
  });

  it("#192 the guard reports a table whose only index does not start with user_id", () => {
    db.exec("CREATE TABLE throwaway (day TEXT, user_id INTEGER NOT NULL); CREATE INDEX throwaway_day ON throwaway(day, user_id)");
    try {
      expect(hasUserIndex("throwaway")).toBe(false);
    } finally {
      db.exec("DROP TABLE throwaway");
    }
  });

  it("every table with a user_id is reachable through the scoped handle", () => {
    expect(tables.filter((t) => !WITHOUT_USER.has(t)).sort()).toEqual([...SCOPED_TABLES].sort());
  });

  // An INTEGER PRIMARY KEY is the rowid, so PRAGMA index_list has no entry for it.
  it.each([
    ["a natural INTEGER primary key", "day INTEGER PRIMARY KEY", "day"],
    ["an id pinned to one value (singleton)", "id INTEGER PRIMARY KEY CHECK (id = 1)", "id"],
  ])("#192 the guard reports %s", (_, column, key) => {
    db.exec(`CREATE TABLE throwaway (${column}, user_id INTEGER NOT NULL)`);
    try {
      expect(uniqueKeys("throwaway")).toEqual([[key]]);
    } finally {
      db.exec("DROP TABLE throwaway");
    }
  });

  it("the guard sees unique keys (it is not matching nothing)", () => {
    expect(uniqueKeys("checkins")).toContainEqual(["user_id", "date"]);
    expect(uniqueKeys("injury_updates")).toContainEqual(["injury_id", "date"]);
    expect(uniqueKeys("sessions")).toContainEqual(["user_id", "client_id"]);
  });
});
