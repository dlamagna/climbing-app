// The app's REST routes (training data), through the real worker on an in-memory SQLite with every migration
// applied: each route has a success case, each write route a rejection case, and replaying a write with the same
// Idempotency-Key stores it once. Token checks for every route are in routesAuth.test.ts; the coach, feedback and
// connector routes in routesCoach.test.ts. Made-up data only.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

let t: TestApp;
beforeEach(() => {
  t = testApp();
});

const D = "2031-03-10";
const session = (over: Record<string, unknown> = {}) => ({ date: D, type: "boulder", duration_min: 60, rpe: 6, ...over });
const hang = (over: Record<string, unknown> = {}) => ({
  date: D, preset: "Test hangs", on_s: 10, off_s: 3, reps: 5, sets: 2, set_rest_s: 120, completed_reps: 10, ...over,
});

describe("sessions", () => {
  it("POST stores what was sent and GET returns it with its benchmark results", async () => {
    const r = await t.send("POST", "/api/sessions", {
      body: session({ max_grade: "6B", notes: "Test notes", tags: ["crimpy"], gym: "Test Gym", benchmarks: [{ name: "Test lift", value: "20", unit: "kg" }] }),
    });
    expect(r.status).toBe(200);
    const id = r.body.id as number;
    expect(t.rows("SELECT date, type, duration_min, rpe, max_grade, notes, tags, outdoor, gym FROM sessions")).toEqual([
      { date: D, type: "boulder", duration_min: 60, rpe: 6, max_grade: "6B", notes: "Test notes", tags: "crimpy", outdoor: 0, gym: "Test Gym" },
    ]);
    const got = await t.send("GET", `/api/sessions/${id}`);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ id, date: D, type: "boulder", rpe: 6, benchmarks: [{ name: "Test lift", value: "20", unit: "kg" }] });
  });

  it("GET of a session that is not there is a 404", async () => {
    const r = await t.send("GET", "/api/sessions/999");
    expect([r.status, r.body]).toEqual([404, { error: "Session not found" }]);
  });

  it("POST with parts stores one session per type", async () => {
    const r = await t.send("POST", "/api/sessions", {
      body: { date: D, rpe: 5, parts: [{ type: "boulder", duration_min: 40 }, { type: "strength", duration_min: 20 }] },
    });
    expect(r.status).toBe(200);
    expect(r.body.ids).toHaveLength(2);
    expect(t.rows("SELECT type, duration_min FROM sessions ORDER BY id")).toEqual([
      { type: "boulder", duration_min: 40 },
      { type: "strength", duration_min: 20 },
    ]);
  });

  it("POST with new_injury stores the injury linked to the session", async () => {
    const r = await t.send("POST", "/api/sessions", { body: session({ new_injury: { body_part: "finger", side: "left" } }) });
    expect(t.rows("SELECT body_part, side, started_on, session_id FROM injuries")).toEqual([
      { body_part: "finger", side: "left", started_on: D, session_id: r.body.id },
    ]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["no date", { date: undefined }],
    ["a date that is not YYYY-MM-DD", { date: "10/03/2031" }],
    ["no type", { type: undefined }],
    ["zero minutes", { duration_min: 0 }],
    ["an effort above 10", { rpe: 11 }],
    ["an effort of 0", { rpe: 0 }],
    ["a plan_id that is not an integer", { plan_id: "x" }],
    ["tags that do not exist", { tags: ["nonsense"] }],
    ["tags on a session that cannot have them", { type: "strength", tags: ["crimpy"] }],
    ["outdoor on a session that cannot be", { type: "strength", outdoor: true }],
    ["a gym that is not text", { gym: 5 }],
    ["an injury without a body part", { new_injury: { side: "left" } }],
    ["parts with a single entry", { parts: [{ type: "boulder", duration_min: 30 }] }],
    ["benchmarks that are not a list", { benchmarks: "x" }],
  ])("POST rejects %s with a 400 and writes nothing", async (_what, over) => {
    const r = await t.send("POST", "/api/sessions", { body: session(over) });
    expect(r.status).toBe(400);
    expect(typeof r.body.error).toBe("string");
    expect([t.count("sessions"), t.count("injuries"), t.count("benchmarks")]).toEqual([0, 0, 0]);
  });

  it("POST rejects a body that is not JSON without writing", async () => {
    const r = await t.send("POST", "/api/sessions", { body: "{not json" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(t.count("sessions")).toBe(0);
  });

  it("replaying a POST with the same Idempotency-Key returns the same id and stores one session", async () => {
    const first = await t.send("POST", "/api/sessions", { body: session(), key: "key-s1" });
    const again = await t.send("POST", "/api/sessions", { body: session(), key: "key-s1" });
    expect(again.body).toEqual(first.body);
    expect(t.count("sessions")).toBe(1);
    await t.send("POST", "/api/sessions", { body: session(), key: "key-s2" });
    expect(t.count("sessions")).toBe(2);
  });

  it("replaying a POST with parts and a new_injury stores each once", async () => {
    const body = {
      date: D, rpe: 5, new_injury: { body_part: "shoulder" },
      parts: [{ type: "boulder", duration_min: 40 }, { type: "mobility", duration_min: 10 }],
    };
    const first = await t.send("POST", "/api/sessions", { body, key: "key-p1" });
    const again = await t.send("POST", "/api/sessions", { body, key: "key-p1" });
    expect(again.body).toEqual(first.body);
    expect([t.count("sessions"), t.count("injuries")]).toEqual([2, 1]);
  });

  it("PUT replaces the session's fields", async () => {
    const { body } = await t.send("POST", "/api/sessions", { body: session({ notes: "Before" }) });
    const r = await t.send("PUT", `/api/sessions/${body.id}`, { body: session({ type: "lead", duration_min: 90, rpe: 8, notes: "After" }) });
    expect([r.status, r.body]).toEqual([200, { ok: true }]);
    expect(t.rows("SELECT type, duration_min, rpe, notes FROM sessions")).toEqual([{ type: "lead", duration_min: 90, rpe: 8, notes: "After" }]);
  });

  it("PUT of a session that is not there is a 404, and invalid input or parts is a 400 that leaves the session as it was", async () => {
    expect((await t.send("PUT", "/api/sessions/999", { body: session() })).status).toBe(404);
    const { body } = await t.send("POST", "/api/sessions", { body: session() });
    const bad = await t.send("PUT", `/api/sessions/${body.id}`, { body: session({ rpe: 99 }) });
    expect(bad.status).toBe(400);
    const parts = await t.send("PUT", `/api/sessions/${body.id}`, {
      body: { date: D, rpe: 5, parts: [{ type: "boulder", duration_min: 40 }, { type: "strength", duration_min: 20 }] },
    });
    expect(parts.status).toBe(400);
    expect(t.rows("SELECT type, duration_min, rpe FROM sessions")).toEqual([{ type: "boulder", duration_min: 60, rpe: 6 }]);
  });

  it("DELETE removes the session, and a session that is not there is not an error", async () => {
    const { body } = await t.send("POST", "/api/sessions", { body: session() });
    expect((await t.send("DELETE", `/api/sessions/${body.id}`)).body).toEqual({ ok: true });
    expect(t.count("sessions")).toBe(0);
    expect((await t.send("DELETE", "/api/sessions/999")).status).toBe(200);
  });

  it("GET /gyms and /locations list indoor gyms and outdoor locations apart", async () => {
    await t.send("POST", "/api/sessions", { body: session({ gym: "Test Gym" }) });
    await t.send("POST", "/api/sessions", { body: session({ outdoor: true, gym: "Test Crag" }) });
    expect((await t.send("GET", "/api/gyms")).body).toEqual([{ name: "Test Gym", sessions: 1, last_used: D }]);
    expect((await t.send("GET", "/api/locations")).body).toEqual([{ name: "Test Crag", sessions: 1, last_used: D }]);
  });

  it("GET /session-notes lists notes not linked to an injury", async () => {
    await t.send("POST", "/api/sessions", { body: session({ notes: "Test note one" }) });
    await t.send("POST", "/api/sessions", { body: session({ notes: "Test note two", new_injury: { body_part: "finger" } }) });
    await t.send("POST", "/api/sessions", { body: session({ notes: "  " }) });
    expect((await t.send("GET", "/api/session-notes")).body).toMatchObject([{ date: D, type: "boulder", notes: "Test note one" }]);
  });

  it("POST /sessions/:id/warmup marks a hangboard session as a warm-up, and refuses another type", async () => {
    const hb = await t.send("POST", "/api/sessions", { body: session({ type: "hangboard" }) });
    await t.send("POST", "/api/hangs", { body: hang(), key: "run-w" });
    const ok = await t.send("POST", `/api/sessions/${hb.body.id}/warmup`);
    expect(ok.status).toBe(200);
    const boulder = await t.send("POST", "/api/sessions", { body: session() });
    expect((await t.send("POST", `/api/sessions/${boulder.body.id}/warmup`)).status).toBe(400);
    expect((await t.send("POST", "/api/sessions/999/warmup")).status).toBe(404);
  });
});

describe("check-ins", () => {
  it("PUT stores the check-in, GET returns it and DELETE removes it", async () => {
    const put = await t.send("PUT", `/api/checkins/${D}`, { body: { sleep_hours: 7.5, sleep_quality: 2, feeling: 4, drinks: 1, protein: "ok", weight_kg: 70.5, note: "Test note" } });
    expect([put.status, put.body]).toEqual([200, { ok: true }]);
    expect((await t.send("GET", `/api/checkins/${D}`)).body).toMatchObject({
      date: D, sleep_hours: 7.5, sleep_quality: 2, feeling: 4, drinks: 1, protein: "ok", weight_kg: 70.5, note: "Test note",
    });
    expect((await t.send("DELETE", `/api/checkins/${D}`)).body).toEqual({ ok: true });
    expect(t.count("checkins")).toBe(0);
  });

  it("GET of a day without a check-in is a 404", async () => {
    const r = await t.send("GET", `/api/checkins/${D}`);
    expect([r.status, r.body]).toEqual([404, { error: "Check-in not found" }]);
  });

  it("PUT also stores the day's injury follow-ups and quick-added injuries", async () => {
    const inj = await t.send("POST", "/api/injuries", { body: { body_part: "finger", started_on: "2031-03-01" } });
    await t.send("PUT", `/api/checkins/${D}`, {
      body: { feeling: 3, injuries: [{ injury_id: inj.body.id, pain: 3, trend: "same" }], new_injuries: [{ body_part: "wrist" }] },
    });
    expect(t.rows("SELECT injury_id, date, pain, trend FROM injury_updates")).toEqual([{ injury_id: inj.body.id, date: D, pain: 3, trend: "same" }]);
    expect(t.rows("SELECT body_part, started_on FROM injuries ORDER BY id")).toEqual([
      { body_part: "finger", started_on: "2031-03-01" },
      { body_part: "wrist", started_on: D },
    ]);
  });

  it("PUT with another date moves the check-in; onto a taken day it needs overwrite", async () => {
    await t.send("PUT", `/api/checkins/${D}`, { body: { feeling: 2 } });
    const moved = await t.send("PUT", `/api/checkins/${D}`, { body: { feeling: 2, date: "2031-03-11" } });
    expect(moved.status).toBe(200);
    expect(t.rows("SELECT date FROM checkins")).toEqual([{ date: "2031-03-11" }]);
    await t.send("PUT", `/api/checkins/${D}`, { body: { feeling: 5 } });
    const taken = await t.send("PUT", `/api/checkins/${D}`, { body: { feeling: 5, date: "2031-03-11" } });
    expect([taken.status, taken.body]).toEqual([409, { error: "There's already a check-in on that day" }]);
    expect(t.count("checkins")).toBe(2);
    expect((await t.send("PUT", `/api/checkins/${D}`, { body: { feeling: 5, date: "2031-03-11", overwrite: true } })).status).toBe(200);
    expect(t.rows("SELECT date, feeling FROM checkins")).toEqual([{ date: "2031-03-11", feeling: 5 }]);
  });

  it.each<[string, string, unknown]>([
    ["a path date that is not a date", "/api/checkins/tomorrow", { feeling: 3 }],
    ["a body date that is not a date", `/api/checkins/${D}`, { feeling: 3, date: "soon" }],
    ["an injury follow-up with pain out of range", `/api/checkins/${D}`, { feeling: 3, injuries: [{ injury_id: 1, pain: 11 }] }],
    ["a new injury without a body part", `/api/checkins/${D}`, { feeling: 3, new_injuries: [{}] }],
  ])("PUT rejects %s and writes nothing", async (_what, path, body) => {
    const r = await t.send("PUT", path, { body });
    expect(r.status).toBe(400);
    expect([t.count("checkins"), t.count("injuries"), t.count("injury_updates")]).toEqual([0, 0, 0]);
  });

  it("replaying a PUT with the same Idempotency-Key stores the quick-added injury once", async () => {
    const body = { feeling: 3, new_injuries: [{ body_part: "wrist" }, { body_part: "elbow" }] };
    await t.send("PUT", `/api/checkins/${D}`, { body, key: "key-c1" });
    await t.send("PUT", `/api/checkins/${D}`, { body, key: "key-c1" });
    expect([t.count("checkins"), t.count("injuries")]).toEqual([1, 2]);
  });
});

describe("hangboard timer", () => {
  it("POST /hangs stores the log and the hangboard session that carries its load", async () => {
    const r = await t.send("POST", "/api/hangs", { body: hang({ duration_min: 15, edge_mm: 20, grip: "half crimp", added_kg: 5 }), key: "run-1" });
    expect(r.status).toBe(200);
    expect(r.body.session).toMatchObject({ duration_min: 15 });
    expect(t.rows("SELECT date, preset, on_s, off_s, reps, sets, completed_reps, edge_mm, grip, added_kg, warmup, client_id FROM hang_logs")).toEqual([
      { date: D, preset: "Test hangs", on_s: 10, off_s: 3, reps: 5, sets: 2, completed_reps: 10, edge_mm: 20, grip: "half crimp", added_kg: 5, warmup: 0, client_id: "run-1" },
    ]);
    expect(t.rows("SELECT type, duration_min, client_id FROM sessions")).toEqual([{ type: "hangboard", duration_min: 15, client_id: "run-1:session" }]);
  });

  it("POST /hangs without duration_min stores the log and no session", async () => {
    const r = await t.send("POST", "/api/hangs", { body: hang(), key: "run-2" });
    expect(r.body.session).toBeNull();
    expect([t.count("hang_logs"), t.count("sessions")]).toEqual([1, 0]);
  });

  it("POST /hangs rejects a missing or malformed date and writes nothing", async () => {
    for (const date of [undefined, "yesterday"]) {
      expect((await t.send("POST", "/api/hangs", { body: hang({ date }), key: "run-x" })).status).toBe(400);
    }
    expect([t.count("hang_logs"), t.count("sessions")]).toEqual([0, 0]);
  });

  it("replaying POST /hangs with the same key stores the log and its session once", async () => {
    const first = await t.send("POST", "/api/hangs", { body: hang({ duration_min: 15 }), key: "run-3" });
    const again = await t.send("POST", "/api/hangs", { body: hang({ duration_min: 15 }), key: "run-3" });
    expect(again.body.id).toBe(first.body.id);
    expect([t.count("hang_logs"), t.count("sessions")]).toEqual([1, 1]);
  });

  it("PATCH sets the effort of the run's session; a bad effort is a 400, an unknown key a 404", async () => {
    await t.send("POST", "/api/hangs", { body: hang({ duration_min: 15 }), key: "run-4" });
    expect((await t.send("PATCH", "/api/hangs/by-key/run-4/session", { body: { rpe: 9 } })).body).toEqual({ ok: true });
    expect(t.rows("SELECT rpe FROM sessions")).toEqual([{ rpe: 9 }]);
    for (const rpe of [0, 11, "high", undefined]) {
      expect((await t.send("PATCH", "/api/hangs/by-key/run-4/session", { body: { rpe } })).status).toBe(400);
    }
    expect(t.rows("SELECT rpe FROM sessions")).toEqual([{ rpe: 9 }]);
    expect((await t.send("PATCH", "/api/hangs/by-key/nope/session", { body: { rpe: 5 } })).status).toBe(404);
  });

  it("DELETE by key removes the run's session but keeps the log", async () => {
    await t.send("POST", "/api/hangs", { body: hang({ duration_min: 15 }), key: "run-5" });
    expect((await t.send("DELETE", "/api/hangs/by-key/run-5/session")).body).toEqual({ ok: true });
    expect([t.count("hang_logs"), t.count("sessions")]).toEqual([1, 0]);
  });

  it("POST .../done answers ok", async () => {
    expect((await t.send("POST", "/api/hangs/by-key/run-6/done")).body).toEqual({ ok: true });
  });

  it("PUT .../warmup marks the run as a warm-up (dropping its session) or back as training", async () => {
    await t.send("POST", "/api/hangs", { body: hang({ duration_min: 15 }), key: "run-7" });
    const warm = await t.send("PUT", "/api/hangs/by-key/run-7/warmup", { body: { warmup: true } });
    expect(warm.status).toBe(200);
    expect([t.rows("SELECT warmup FROM hang_logs")[0].warmup, t.count("sessions")]).toEqual([1, 0]);
    const train = await t.send("PUT", "/api/hangs/by-key/run-7/warmup", { body: { warmup: false, duration_min: 12 } });
    expect(train.status).toBe(200);
    expect([t.rows("SELECT warmup FROM hang_logs")[0].warmup, t.rows("SELECT duration_min FROM sessions")]).toEqual([0, [{ duration_min: 12 }]]);
  });

  it("PUT .../warmup rejects a warmup that is not true or false without changing anything", async () => {
    await t.send("POST", "/api/hangs", { body: hang({ duration_min: 15 }), key: "run-8" });
    for (const warmup of ["yes", 1, undefined]) {
      expect((await t.send("PUT", "/api/hangs/by-key/run-8/warmup", { body: { warmup } })).status).toBe(400);
    }
    expect([t.rows("SELECT warmup FROM hang_logs")[0].warmup, t.count("sessions")]).toEqual([0, 1]);
  });

  it("DELETE /hangs/:id removes the log", async () => {
    const { body } = await t.send("POST", "/api/hangs", { body: hang(), key: "run-9" });
    expect((await t.send("DELETE", `/api/hangs/${body.id}`)).body).toEqual({ ok: true });
    expect(t.count("hang_logs")).toBe(0);
  });
});

describe("timer presets", () => {
  const preset = (over: Record<string, unknown> = {}) => ({ name: "Test preset", prep_s: 5, on_s: 7, off_s: 3, reps: 6, sets: 3, set_rest_s: 90, sort: 99, ...over });

  it("POST stores the preset, GET lists it (after the built-in ones), PUT changes it and DELETE removes it", async () => {
    const builtIn = t.count("timer_presets");
    const a = await t.send("POST", "/api/presets", { body: preset({ edge_mm: 20, grip: "half crimp", added_kg: 2.5, notes: "Test" }) });
    expect(a.status).toBe(200);
    const list = (await t.send("GET", "/api/presets")).body as { id: number; name: string }[];
    expect(list).toHaveLength(builtIn + 1);
    expect(list.at(-1)).toMatchObject({ id: a.body.id, name: "Test preset", prep_s: 5, on_s: 7, reps: 6, edge_mm: 20, grip: "half crimp", added_kg: 2.5 });
    expect((await t.send("PUT", `/api/presets/${a.body.id}`, { body: preset({ name: "Renamed", on_s: 8 }) })).body).toEqual({ ok: true });
    expect(t.rows("SELECT name, on_s, edge_mm FROM timer_presets WHERE id = ?", a.body.id)).toEqual([{ name: "Renamed", on_s: 8, edge_mm: null }]);
    expect((await t.send("DELETE", `/api/presets/${a.body.id}`)).body).toEqual({ ok: true });
    expect(t.count("timer_presets")).toBe(builtIn);
  });

  // The route has no validation of its own: a preset the database refuses (here a missing required field) comes
  // back as a generic server error, not a 400. Nothing is stored either way.
  it("POST of a preset the database refuses stores nothing", async () => {
    const before = t.count("timer_presets");
    const r = await t.send("POST", "/api/presets", { body: { name: "Test preset" } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(t.count("timer_presets")).toBe(before);
  });

  it("PUT of a preset the database refuses leaves it as it was", async () => {
    const a = await t.send("POST", "/api/presets", { body: preset() });
    const r = await t.send("PUT", `/api/presets/${a.body.id}`, { body: { name: "Renamed" } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(t.rows("SELECT name, on_s FROM timer_presets WHERE id = ?", a.body.id)).toEqual([{ name: "Test preset", on_s: 7 }]);
  });
});

describe("injuries", () => {
  it("POST stores the injury (with its starting pain as that day's update), GET lists it as active", async () => {
    const r = await t.send("POST", "/api/injuries", { body: { body_part: "finger", side: "left", description: "Test description", started_on: "2031-03-01", pain: 4 } });
    expect(r.status).toBe(200);
    expect(t.rows("SELECT body_part, side, description, started_on, resolved_on FROM injuries")).toEqual([
      { body_part: "finger", side: "left", description: "Test description", started_on: "2031-03-01", resolved_on: null },
    ]);
    expect(t.rows("SELECT date, pain FROM injury_updates")).toEqual([{ date: "2031-03-01", pain: 4 }]);
    const list = (await t.send("GET", "/api/injuries")).body;
    expect(list.active).toMatchObject([{ id: r.body.id, body_part: "finger" }]);
    expect(list.resolved).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["no body part", { body_part: " " }],
    ["a side that is not left, right or both", { side: "up" }],
    ["a start date that is not a date", { started_on: "March" }],
    ["a resolved date before the start", { resolved_on: "2031-02-01" }],
    ["a session id that is not an integer", { session_id: "a" }],
    ["pain above 10", { pain: 11 }],
  ])("POST rejects %s and writes nothing", async (_what, over) => {
    const r = await t.send("POST", "/api/injuries", { body: { body_part: "finger", started_on: "2031-03-01", ...over } });
    expect(r.status).toBe(400);
    expect([t.count("injuries"), t.count("injury_updates")]).toEqual([0, 0]);
  });

  it("replaying POST with the same key stores the injury once", async () => {
    const body = { body_part: "finger", started_on: "2031-03-01" };
    const first = await t.send("POST", "/api/injuries", { body, key: "key-i1" });
    const again = await t.send("POST", "/api/injuries", { body, key: "key-i1" });
    expect(again.body).toEqual(first.body);
    expect(t.count("injuries")).toBe(1);
  });

  async function injury() {
    return (await t.send("POST", "/api/injuries", { body: { body_part: "finger", started_on: "2031-03-01" } })).body.id as number;
  }

  it("POST /:id/updates stores one update per day (a second replaces it), DELETE /:id/updates/:date removes it", async () => {
    const id = await injury();
    await t.send("POST", `/api/injuries/${id}/updates`, { body: { date: D, pain: 3, trend: "worse", red_flags: ["swelling"], stiffness: true, note: "Test" } });
    await t.send("POST", `/api/injuries/${id}/updates`, { body: { date: D, pain: 2 } });
    expect(t.rows("SELECT date, pain FROM injury_updates")).toEqual([{ date: D, pain: 2 }]);
    expect((await t.send("DELETE", `/api/injuries/${id}/updates/${D}`)).body).toEqual({ ok: true });
    expect(t.count("injury_updates")).toBe(0);
  });

  it.each<[string, Record<string, unknown>]>([
    ["no date", { date: undefined }],
    ["pain missing", { pain: undefined }],
    ["a trend that does not exist", { trend: "sideways" }],
    ["a red flag that does not exist", { red_flags: ["itchy"] }],
  ])("POST /:id/updates rejects %s and writes nothing", async (_what, over) => {
    const id = await injury();
    const r = await t.send("POST", `/api/injuries/${id}/updates`, { body: { date: D, pain: 3, ...over } });
    expect(r.status).toBe(400);
    expect(t.count("injury_updates")).toBe(0);
  });

  it("PUT /:id corrects the injury; invalid input leaves it as it was", async () => {
    const id = await injury();
    expect((await t.send("PUT", `/api/injuries/${id}`, { body: { body_part: "elbow", side: "right", description: "Fixed", started_on: "2031-02-20", resolved_on: null } })).body).toEqual({ ok: true });
    expect(t.rows("SELECT body_part, side, description, started_on FROM injuries")).toEqual([{ body_part: "elbow", side: "right", description: "Fixed", started_on: "2031-02-20" }]);
    const bad = await t.send("PUT", `/api/injuries/${id}`, { body: { body_part: "", started_on: "2031-02-20" } });
    expect(bad.status).toBe(400);
    expect(t.rows("SELECT body_part FROM injuries")).toEqual([{ body_part: "elbow" }]);
  });

  it("POST /:id/resolve heals it (not before it started), /reopen makes it active again", async () => {
    const id = await injury();
    const early = await t.send("POST", `/api/injuries/${id}/resolve`, { body: { date: "2031-02-01" } });
    expect(early.status).toBe(400);
    expect(t.rows("SELECT resolved_on FROM injuries")).toEqual([{ resolved_on: null }]);
    expect((await t.send("POST", `/api/injuries/${id}/resolve`, { body: { date: D } })).body).toEqual({ ok: true });
    const list = (await t.send("GET", "/api/injuries")).body;
    expect([list.active.length, list.resolved.length]).toEqual([0, 1]);
    expect(list.resolved[0].updates).toBeInstanceOf(Array);
    expect((await t.send("POST", `/api/injuries/${id}/reopen`, { body: {} })).body).toEqual({ ok: true });
    expect(t.rows("SELECT resolved_on FROM injuries")).toEqual([{ resolved_on: null }]);
    expect((await t.send("POST", `/api/injuries/${id}/resolve`, { body: { date: "soon" } })).status).toBe(400);
  });

  it("DELETE removes the injury and its updates", async () => {
    const id = await injury();
    await t.send("POST", `/api/injuries/${id}/updates`, { body: { date: D, pain: 1 } });
    expect((await t.send("DELETE", `/api/injuries/${id}`)).body).toEqual({ ok: true });
    expect([t.count("injuries"), t.count("injury_updates")]).toEqual([0, 0]);
  });
});

describe("plan", () => {
  it("POST adds an entry by hand, GET lists the range, PUT status sets it and DELETE removes it", async () => {
    expect((await t.send("POST", "/api/plan", { body: { date: "2031-03-11", title: "Test session", type: "boulder", intensity: "easy", details: "Test" } })).body).toEqual({ ok: true });
    expect(t.rows("SELECT date, title, type, intensity, source FROM plan")).toEqual([{ date: "2031-03-11", title: "Test session", type: "boulder", intensity: "easy", source: "app" }]);
    const list = (await t.send("GET", `/api/plan?from=${D}&today=${D}`)).body;
    expect(list).toMatchObject([{ date: "2031-03-11", title: "Test session" }]);
    const id = list[0].id;
    expect((await t.send("PUT", `/api/plan/${id}/status`, { body: { status: "skipped" } })).body).toEqual({ ok: true });
    expect(t.rows("SELECT status_override FROM plan")).toEqual([{ status_override: "skipped" }]);
    expect((await t.send("PUT", `/api/plan/${id}/status`, { body: { status: null } })).status).toBe(200);
    expect(t.rows("SELECT status_override FROM plan")).toEqual([{ status_override: null }]);
    expect((await t.send("DELETE", `/api/plan/${id}`)).body).toEqual({ ok: true });
    expect(t.count("plan")).toBe(0);
  });

  it("GET without today falls back to the profile's timezone date, and needs a valid from", async () => {
    expect((await t.send("GET", `/api/plan?from=${D}`)).status).toBe(200);
    expect((await t.send("GET", "/api/plan?from=x")).status).toBe(400);
    expect((await t.send("GET", "/api/plan")).status).toBe(400);
  });

  it.each<[string, Record<string, unknown>]>([
    ["no title", { title: "" }],
    ["a date that is not a date", { date: "monday" }],
    ["expected benchmarks that are not a list", { expected_benchmarks: "x" }],
  ])("POST rejects %s and writes nothing", async (_what, over) => {
    const r = await t.send("POST", "/api/plan", { body: { date: D, title: "Test", ...over } });
    expect(r.status).toBe(400);
    expect(t.count("plan")).toBe(0);
  });

  it("PUT status rejects a status that does not exist, and an entry that is not there is a 404", async () => {
    await t.send("POST", "/api/plan", { body: { date: D, title: "Test" } });
    const id = t.rows("SELECT id FROM plan")[0].id;
    expect((await t.send("PUT", `/api/plan/${id}/status`, { body: { status: "maybe" } })).status).toBe(400);
    expect((await t.send("PUT", `/api/plan/${id}/status`, { body: {} })).status).toBe(400);
    expect(t.rows("SELECT status_override FROM plan")).toEqual([{ status_override: null }]);
    expect((await t.send("PUT", "/api/plan/999/status", { body: { status: "skipped" } })).status).toBe(404);
  });
});

describe("benchmarks and weights", () => {
  it("POST stores a result as text, GET lists newest first, DELETE removes one", async () => {
    await t.send("POST", "/api/benchmarks", { body: { date: "2031-03-01", name: "Test lift", value: 20, unit: "kg", notes: "Test" } });
    await t.send("POST", "/api/benchmarks", { body: { date: D, name: "Test lift", value: "22.5" } });
    const list = (await t.send("GET", "/api/benchmarks")).body;
    expect(list).toMatchObject([{ date: D, value: "22.5", unit: null }, { date: "2031-03-01", value: "20", unit: "kg", notes: "Test" }]);
    expect((await t.send("DELETE", `/api/benchmarks/${list[0].id}`)).body).toEqual({ ok: true });
    expect(t.count("benchmarks")).toBe(1);
  });

  it.each<[string, Record<string, unknown>]>([
    ["no name", { name: "" }],
    ["no value", { value: undefined }],
    ["a date that is not a date", { date: "x" }],
  ])("POST rejects %s and writes nothing", async (_what, over) => {
    const r = await t.send("POST", "/api/benchmarks", { body: { date: D, name: "Test", value: 1, ...over } });
    expect(r.status).toBe(400);
    expect(t.count("benchmarks")).toBe(0);
  });

  it("GET /weights lists weigh-ins in the range, oldest first, and needs both dates", async () => {
    await t.send("PUT", "/api/checkins/2031-03-02", { body: { weight_kg: 71.2 } });
    await t.send("PUT", "/api/checkins/2031-03-01", { body: { weight_kg: 71.5 } });
    await t.send("PUT", "/api/checkins/2031-03-03", { body: { feeling: 3 } });
    await t.send("PUT", "/api/checkins/2031-04-01", { body: { weight_kg: 70 } });
    expect((await t.send("GET", "/api/weights?from=2031-03-01&to=2031-03-31")).body).toEqual([
      { date: "2031-03-01", weight_kg: 71.5 },
      { date: "2031-03-02", weight_kg: 71.2 },
    ]);
    expect((await t.send("GET", "/api/weights?from=2031-03-01")).status).toBe(400);
  });
});

describe("read-only views", () => {
  it("GET /today and /history reflect what was logged", async () => {
    await t.send("POST", "/api/sessions", { body: session() });
    const today = await t.send("GET", `/api/today?date=${D}`);
    expect(today.status).toBe(200);
    expect(JSON.stringify(today.body)).toContain('"boulder"');
    const hist = await t.send("GET", `/api/history?from=2031-03-01&to=${D}`);
    expect(hist.status).toBe(200);
    expect(hist.body.sessions).toMatchObject([{ date: D, type: "boulder" }]);
    expect(hist.body.load).toBeDefined();
    const only = await t.send("GET", `/api/history?from=2031-03-01&to=${D}&only=sessions`);
    expect(Object.keys(only.body)).toEqual(["sessions"]);
  });

  it("#157 GET /history gives each gym and crag a colour slot that stays", async () => {
    await t.send("POST", "/api/sessions", { body: session({ gym: "Granite Loft" }) });
    await t.send("POST", "/api/sessions", { body: session({ gym: "Far Crag", outdoor: true }) });
    const url = `/api/history?from=2031-03-01&to=${D}`;
    const first = (await t.send("GET", url)).body.gym_colors;
    expect(first).toEqual([
      { outdoor: 0, gym_key: "granite loft", slot: 0 },
      { outdoor: 1, gym_key: "far crag", slot: 1 },
    ]);
    await t.send("POST", "/api/sessions", { body: session({ gym: "Boulder Barn" }) });
    expect((await t.send("GET", url)).body.gym_colors).toEqual([...first, { outdoor: 0, gym_key: "boulder barn", slot: 2 }]);
  });

  it("GET /today and /history need valid dates", async () => {
    for (const path of ["/api/today", "/api/today?date=x", "/api/history?from=2031-03-01", "/api/history?to=2031-03-01&from=x"]) {
      expect((await t.send("GET", path)).status, path).toBe(400);
    }
  });

  it("GET /setup says whether the app is fresh, and turns false after the first data", async () => {
    expect((await t.send("GET", "/api/setup")).body).toEqual({ fresh: true });
    await t.send("POST", "/api/sessions", { body: session() });
    expect((await t.send("GET", "/api/setup")).body).toEqual({ fresh: false });
  });
});

describe("profile", () => {
  it("PUT stores the keys and returns the profile, GET returns it", async () => {
    const put = await t.send("PUT", "/api/profile", { body: { name: "Test climber", timezone: "Europe/London" } });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ name: "Test climber", timezone: "Europe/London" });
    expect((await t.send("GET", "/api/profile")).body).toMatchObject({ name: "Test climber", timezone: "Europe/London" });
  });

  it("PUT with null or an empty string removes a key", async () => {
    await t.send("PUT", "/api/profile", { body: { goal: "Test goal", level: "Test level" } });
    const r = await t.send("PUT", "/api/profile", { body: { goal: null, level: "" } });
    expect(r.body).not.toHaveProperty("goal");
    expect(r.body).not.toHaveProperty("level");
  });

  it("PUT cannot change the coach switch; only PUT /coach/enabled does", async () => {
    const r = await t.send("PUT", "/api/profile", { body: { coach_enabled: "on" } });
    expect(r.status).toBe(200);
    expect(t.rows("SELECT * FROM profile WHERE key = 'coach_enabled'")).toEqual([]);
  });
});

describe("export", () => {
  it("GET /export returns every table as a JSON download, without the secrets table", async () => {
    await t.send("POST", "/api/sessions", { body: session({ notes: "Test export note" }) });
    const r = await t.send("GET", "/api/export");
    expect(r.status).toBe(200);
    expect(r.res.headers.get("content-disposition")).toMatch(/^attachment; filename="[^"]+\.json"$/);
    expect(r.res.headers.get("cache-control")).toBe("no-store");
    expect(r.body.tables.sessions).toMatchObject([{ notes: "Test export note" }]);
    expect(Object.keys(r.body.tables)).not.toContain("_routine_secrets");
  });

  it("GET /export?format=csv&table=… returns one table as CSV; a bad format or table is a 400", async () => {
    await t.send("POST", "/api/sessions", { body: session({ notes: "Test export note" }) });
    const r = await t.send("GET", "/api/export?format=csv&table=sessions");
    expect(r.status).toBe(200);
    expect(r.res.headers.get("content-type")).toContain("text/csv");
    expect(r.body).toContain("Test export note");
    for (const path of ["/api/export?format=xml", "/api/export?format=csv", "/api/export?format=csv&table=nope", "/api/export?format=csv&table=_routine_secrets"]) {
      expect((await t.send("GET", path)).status, path).toBe(400);
    }
  });
});
