// Quota cost (#192): rows read are the daily limit all users share, so a user's read must seek to that user's rows.
// The statements are recorded from the real worker (as the scoped handle rewrote them) and checked with
// EXPLAIN QUERY PLAN. Made-up data only.
import { beforeAll, describe, expect, it } from "vitest";
import { MCP_TOKEN, polyfillTimingSafeEqual, testApp } from "./testkit";

const D = "2031-03-10";
// A whole unique key under one parent row, which is one user's: at most one row.
const ONE_ROW = /\((session_id=\? AND name=\?|injury_id=\? AND date=\?)\)/;
const statements = new Set<string>();
let plans: { sql: string; plan: string[] }[] = [];

beforeAll(async () => {
  polyfillTimingSafeEqual();
  const t = testApp();
  const db = t.env.DB as D1Database;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    statements.add(sql);
    return prepare(sql);
  };
  const send = async (method: string, path: string, body?: unknown, key?: string) => {
    const reply = await t.send(method, path, { body, key });
    expect(reply.status, `${method} ${path}`).toBeLessThan(300);
    await new Promise((r) => setTimeout(r, 20)); // what a write starts in the background
  };
  const tool = async (name: string) => {
    const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } };
    const reply = await t.send("POST", "/mcp", { body, token: MCP_TOKEN });
    expect(reply.body.result.isError, name).toBeFalsy();
  };

  await send("PUT", "/api/coach/enabled", { enabled: true });
  await send("PUT", "/api/coach/routine-setup", { url: "https://api.anthropic.com/v1/claude_code/routines/trig_abc123/fire", token: "t".repeat(24) });
  await send("PUT", `/api/checkins/${D}`, { sleep_quality: 2, feeling: 3 });
  await send("POST", "/api/plan", { date: D, title: "Easy", type: "boulder" });
  await send("POST", "/api/sessions", { date: D, type: "boulder", duration_min: 60, rpe: 6, plan_id: 1, benchmarks: [{ name: "Test lift", value: "10" }] }, "k1");
  await send("GET", "/api/sessions/1");
  await send("PUT", "/api/sessions/1", { date: D, type: "boulder", duration_min: 70, rpe: 6, benchmarks: [{ name: "Test lift", value: "" }] });
  await send("POST", "/api/injuries", { body_part: "test part", started_on: D });
  await send("POST", "/api/injuries/1/updates", { date: D, pain: 2 });
  for (const path of ["today", "history", "injuries", "plan", "coach/routines"]) await send("GET", `/api/${path}?date=${D}&today=${D}&from=${D}&to=${D}`);
  await tool("get_overview");
  await tool("start_daily_review");
  await send("DELETE", `/api/injuries/1/updates/${D}`);
  await send("DELETE", "/api/injuries/1");

  // Foreign key actions are not the app's reads: leave them out of the plans.
  t.sqlite.exec("PRAGMA foreign_keys = OFF");
  plans = [...statements]
    .filter((sql) => /^\s*(select|insert|update|delete)\b/i.test(sql) && /user_id = 1\b/.test(sql)) // (an INSERT ... WHERE NOT EXISTS reads too)
    .map((sql) => ({
      sql: sql.replace(/\s+/g, " "),
      plan: t.sqlite
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...Array((sql.match(/\?/g) ?? []).length).fill(1))
        .map((r) => String(r.detail)),
    }));
});

describe("query plans", () => {
  it("#192 every user-filtered statement seeks by user_id or by row id", () => {
    expect(plans.length).toBeGreaterThan(30);
    const bad = plans.flatMap(({ sql, plan }) =>
      plan
        .filter((line) => /^(SCAN|SEARCH) (?!CONSTANT ROW|json_)/.test(line) && !/\(user_id=\?|INTEGER PRIMARY KEY/.test(line) && !ONE_ROW.test(line))
        .map((line) => `${line} <= ${sql}`),
    );
    expect(bad).toEqual([]);
  });

  // A user_id index alone still reads everything that user ever logged: these filters are part of the seek too.
  it.each([
    ["a session's benchmark results", /FROM \(SELECT \* FROM benchmarks [^)]*\) AS benchmarks WHERE session_id = \?/, "benchmarks", "user_id=? AND session_id=?"],
    ["an injury's updates", /FROM injury_updates WHERE user_id = 1 AND \( ?injury_id = \?\s*\)/, "injury_updates", "user_id=? AND injury_id=?"],
    ["the review already started for a session", /session_id >= \?/, "routine_starts", "user_id=? AND started_by=? AND routine=? AND session_id>?"],
  ])("#192 %s are found through an index", (_, statement, table, seek) => {
    const found = plans.filter((p) => statement.test(p.sql));
    expect(found.length, "statement not recorded").toBeGreaterThan(0);
    for (const p of found) expect(p.plan.join("\n"), p.sql).toMatch(new RegExp(`SEARCH ${table} USING (COVERING )?INDEX \\w+ \\(${seek.replace(/[?]/g, "\\?")}`));
  });
});
