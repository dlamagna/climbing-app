// The scoped handle lets SQLite read through the per-user indexes, which changes the order of rows that have no
// ORDER BY, and a replayed write must not depend on rows that changed since (#183). Made-up data only.
import { beforeAll, describe, expect, it } from "vitest";
import { MCP_TOKEN, polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const D = "2031-03-10";
const session = (over: Record<string, unknown> = {}) => ({ date: D, type: "boulder", duration_min: 60, rpe: 6, ...over });

// Client ids that sort the opposite way to the row ids.
async function twoSessions() {
  const t = testApp();
  for (const key of ["c", "b", "a"]) await t.send("POST", "/api/sessions", { body: session(), key });
  return t;
}

describe("row order", () => {
  it("a rest day links the first session logged, not the first client id", async () => {
    const t = await twoSessions();
    await t.send("POST", "/api/plan", { body: { date: D, title: "Rest", type: "rest" } });
    const plan = await t.send("GET", `/api/plan?from=${D}&to=${D}&today=${D}`);
    expect(plan.body[0].session_id).toBe(1);
  });

  it("the export lists rows in id order", async () => {
    const t = await twoSessions();
    const file = await t.send("GET", "/api/export");
    expect(file.body.tables.sessions.map((s: { id: number }) => s.id)).toEqual([1, 2, 3]);
    const csv = await t.send("GET", "/api/export?format=csv&table=sessions");
    expect(String(csv.body).trim().split("\r\n").slice(1).map((l) => l.split(",")[0])).toEqual(["1", "2", "3"]);
  });
});

const overview = async (t: TestApp) => {
  t.sqlite.exec("INSERT OR REPLACE INTO profile (key, value) VALUES ('coach_enabled', 'on')");
  const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_overview", arguments: {} } };
  const reply = await t.send("POST", "/mcp", { body, token: MCP_TOKEN });
  return JSON.parse(reply.body.result.content[0].text);
};

// Each test adds an index that hands rows with equal dates to SQLite in another order, as a later migration could.
describe("get_overview lists with equal dates", () => {
  it("#192 benchmarks of one day come newest first", async () => {
    const t = testApp();
    for (const name of ["first", "second", "third"]) await t.send("POST", "/api/benchmarks", { body: { date: D, name, value: "1" } });
    t.sqlite.exec("DROP INDEX benchmarks_user; CREATE INDEX other_order ON benchmarks(user_id, date, name DESC)");
    expect((await overview(t)).benchmarks.map((b: { name: string }) => b.name)).toEqual(["third", "second", "first"]);
  });

  it("#192 injuries resolved on one day come in the order they were logged, as in the app", async () => {
    const t = testApp();
    for (const part of ["part a", "part b", "part c"]) await t.send("POST", "/api/injuries", { body: { body_part: part, started_on: D, resolved_on: D } });
    t.sqlite.exec("CREATE INDEX other_order ON injuries(user_id, resolved_on, body_part)");
    const logged = ["part a", "part b", "part c"];
    expect((await overview(t)).recently_resolved_injuries.map((i: { body_part: string }) => i.body_part)).toEqual(logged);
    expect((await t.send("GET", "/api/injuries")).body.resolved.map((i: { body_part: string }) => i.body_part)).toEqual(logged);
  });
});

describe("replay", () => {
  it("returns the stored session even after its plan entry was deleted", async () => {
    const t = testApp();
    await t.send("POST", "/api/plan", { body: { date: D, title: "Easy" } });
    const body = session({ plan_id: 1 });
    const first = await t.send("POST", "/api/sessions", { body, key: "k" });
    await t.send("DELETE", "/api/plan/1");
    const again = await t.send("POST", "/api/sessions", { body, key: "k" });
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(t.count("sessions")).toBe(1);
  });
});
