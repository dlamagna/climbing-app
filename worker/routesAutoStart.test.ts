// After a successful write through the REST API, a newly logged session starts the coach review through the saved
// trigger (worker/autoStart.ts), once, and failed or rejected writes start nothing. Real clock (the session's
// timestamp comes from SQLite); the trigger call is a stub (testkit.ts). Made-up data only.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const URL_OK = "https://api.anthropic.com/v1/claude_code/routines/trig_abc123/fire";
const body = { date: "2031-03-10", type: "boulder", duration_min: 60, rpe: 6 };

let t: TestApp;
beforeEach(async () => {
  t = testApp();
  t.sqlite.exec("INSERT INTO profile (key, value) VALUES ('coach_enabled', 'on')");
  await t.send("PUT", "/api/coach/routine-setup", { body: { url: URL_OK, token: "t".repeat(24) } });
});

describe("starting the review after a write", () => {
  it("a rejected session write starts nothing", async () => {
    expect((await t.send("POST", "/api/sessions", { body: { ...body, rpe: 99 } })).status).toBe(400);
    expect((await t.send("POST", "/api/sessions", { body, token: "x".repeat(32) })).status).toBe(401);
    await new Promise((r) => setTimeout(r, 50));
    expect(t.outbound).toEqual([]);
    expect(t.count("routine_starts")).toBe(0);
  });

  it("a logged session starts the review once, even when the write is replayed", async () => {
    await t.send("POST", "/api/sessions", { body, key: "key-r1" });
    await t.send("POST", "/api/sessions", { body, key: "key-r1" });
    await new Promise((r) => setTimeout(r, 50));
    expect(t.outbound).toHaveLength(1);
    expect(t.rows("SELECT routine, started_by, status FROM routine_starts")).toEqual([{ routine: "review", started_by: "session", status: "started" }]);
  });
});
