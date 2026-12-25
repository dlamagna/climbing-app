// The query tool on the real Workers runtime (#229): its Durable Object, synchronous transaction and rollback, which
// the unit tests only stand in for. Made-up data only.
// No page, so no browser and none of fixtures.ts: the rows it reads are told apart by their date.
import { expect, test } from "@playwright/test";
import { APP_TOKEN, MCP_TOKEN } from "./env.mjs";

const DATE = "2031-03-10";

test("#229 query runs on a private copy that is gone after each call", async ({ request }) => {
  const app = { Authorization: `Bearer ${APP_TOKEN}` };
  expect((await request.put("/api/coach/enabled", { headers: app, data: { enabled: true } })).ok()).toBeTruthy();
  const session = { date: DATE, type: "boulder", duration_min: 60, rpe: 5, notes: "made-up e2e session" };
  expect((await request.post("/api/sessions", { headers: app, data: session })).ok()).toBeTruthy();

  const query = async (sql: string) => {
    const res = await request.post("/mcp", {
      headers: { Authorization: `Bearer ${MCP_TOKEN}` },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "query", arguments: { sql } } },
    });
    const { result } = await res.json();
    return { isError: result.isError === true, text: result.content[0].text as string };
  };
  const rows = async (sql: string) => {
    const r = await query(sql);
    expect(r.isError, `${sql}: ${r.text}`).toBe(false);
    return JSON.parse(r.text);
  };

  const notes = [{ notes: session.notes }];
  const mine = `SELECT DISTINCT notes FROM sessions WHERE date = '${DATE}'`;
  // The second call would fail with "table sessions already exists" had the first copy stayed.
  expect(await rows(mine)).toEqual(notes);
  expect(await rows(mine.replace("sessions", 'main."sessions"'))).toEqual(notes);

  const many = await rows("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600) SELECT i, notes FROM n, (SELECT notes FROM sessions LIMIT 1)");
  expect(many.truncated).toBe(true);
  expect(many.rows).toHaveLength(500);

  expect((await query("SELECT nothing FROM sessions")).text).toContain("nothing");
  expect((await query("SELECT * FROM users")).isError).toBe(true);
  const together = await Promise.all([1, 2, 3, 4, 5].map(() => rows(mine)));
  expect(together).toEqual(Array(5).fill(notes));
  // Every table the tool copies can be built from the live schema.
  const all = await rows(
    "SELECT (SELECT COUNT(*) FROM benchmarks) + (SELECT COUNT(*) FROM checkins) + (SELECT COUNT(*) FROM climber_notes) + " +
      "(SELECT COUNT(*) FROM coach_notes) + (SELECT COUNT(*) FROM coach_questions) + (SELECT COUNT(*) FROM coach_runs) + " +
      "(SELECT COUNT(*) FROM connector_use) + (SELECT COUNT(*) FROM hang_logs) + (SELECT COUNT(*) FROM injuries) + " +
      "(SELECT COUNT(*) FROM injury_updates) + (SELECT COUNT(*) FROM plan) + (SELECT COUNT(*) FROM profile) + " +
      "(SELECT COUNT(*) FROM routine_starts) + (SELECT COUNT(*) FROM sessions) + (SELECT COUNT(*) FROM timer_presets) AS n",
  );
  expect(all[0].n).toBeGreaterThan(0);
  // Back off for the other tests.
  await request.put("/api/coach/enabled", { headers: app, data: { enabled: false } });
});
