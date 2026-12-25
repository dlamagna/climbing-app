// Isolation of the REST API (#183): the owner's data is seeded through the API, then a second user tries to read,
// change and delete it on every route, guessing ids and client ids. Made-up data only.
//
// Each user sends their own app token (#185).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "./index";
import { resetCooldowns } from "./routines";
import { SCOPED_TABLES } from "./scoped";
import { APP_TOKEN, addUser, polyfillTimingSafeEqual, testApp, type Reply, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const A = 1;
const B = 2;
const D = "2031-03-10";
const MARK = "alpha"; // in every piece of text user A writes
let t: TestApp;
let user: number;
let tokenB: string;

beforeEach(async () => {
  resetCooldowns();
  t = testApp();
  tokenB = addUser(t.sqlite, B).app;
  user = A;
  await seedA();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const session = (over: Record<string, unknown> = {}) => ({ date: D, type: "boulder", duration_min: 60, rpe: 6, ...over });
const hang = (over: Record<string, unknown> = {}) => ({
  date: D, preset: "Test hangs", on_s: 10, off_s: 3, reps: 5, sets: 2, set_rest_s: 120, completed_reps: 10, duration_min: 8, ...over,
});

const ids: Record<"session" | "injury" | "resolved" | "plan" | "preset" | "benchmark" | "feedback" | "hang" | "question", number> =
  {} as never;

async function ok(r: Promise<Reply>): Promise<any> {
  const reply = await r;
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body;
}
const send = (method: string, path: string, body?: unknown, key?: string) => t.send(method, `/api${path}`, { body, key, token: user === A ? APP_TOKEN : tokenB });
const idOf = (table: string) => Number(t.rows(`SELECT MAX(id) AS id FROM ${table} WHERE user_id = ${A}`)[0].id);

async function seedA() {
  await ok(send("PUT", "/coach/enabled", { enabled: true }));
  await ok(send("PUT", "/profile", { name: `${MARK} climber` }));
  await ok(send("POST", "/plan", { date: D, title: `${MARK} plan` }));
  ids.plan = idOf("plan");
  ids.session = (
    await ok(
      send("POST", "/sessions", session({ notes: `${MARK} notes`, gym: `${MARK} gym`, plan_id: ids.plan, benchmarks: [{ name: `${MARK} lift`, value: "20" }] }), "same-key"),
    )
  ).id;
  await ok(send("POST", "/sessions", session({ outdoor: true, gym: `${MARK} crag` })));
  await ok(send("PUT", `/checkins/${D}`, { note: `${MARK} checkin`, drinks: 1, weight_kg: 70 }));
  ids.hang = (await ok(send("POST", "/hangs", hang({ notes: `${MARK} hang` }), "hang-key"))).id;
  ids.injury = (await ok(send("POST", "/injuries", { body_part: `${MARK} finger`, started_on: D, pain: 3 }, "injury-key"))).id;
  ids.resolved = (await ok(send("POST", "/injuries", { body_part: `${MARK} elbow`, started_on: "2031-03-01", resolved_on: "2031-03-02" }))).id;
  ids.preset = (await ok(send("POST", "/presets", { name: `${MARK} preset`, prep_s: 5, on_s: 10, off_s: 3, reps: 5, sets: 1, set_rest_s: 60 }))).id;
  await ok(send("POST", "/coach/notes", { text: `${MARK} note` }, "note-key"));
  await ok(send("PUT", "/coach/routine-setup", { url: "https://api.anthropic.com/v1/claude_code/routines/trig_alpha1/fire", token: "alpha-token" }));
  ids.feedback = (await ok(send("POST", "/feedback", { text: `${MARK} feedback` }, "feedback-key"))).id;
  await ok(send("POST", "/benchmarks", { date: D, name: `${MARK} test`, value: 1 }));
  ids.benchmark = idOf("benchmarks");
  t.sqlite.exec(
    `INSERT INTO coach_notes (date, text) VALUES ('${D}', '${MARK} coach note');
     INSERT INTO coach_runs (outcome, summary, seen_through) VALUES ('updated', '${MARK} run', '2031-03-10T00:00:00Z');
     INSERT INTO coach_questions (question, expires_on) VALUES ('${MARK} question?', '2031-03-20');`,
  );
  ids.question = idOf("coach_questions");
}

// Every row of one user in every table, as SQLite holds it. Left out: the feedback the second user sent, which is
// kept in the first user's (the owner's) rows until they approve it (#210).
const snapshot = (userId: number) =>
  Object.fromEntries(
    SCOPED_TABLES.map((table) => {
      const theirs = table === "app_feedback" ? ` AND source_instance IS NOT 'user:${B}'` : "";
      return [table, t.rows(`SELECT * FROM ${table} WHERE user_id = ?${theirs} ORDER BY rowid`, userId)];
    }),
  );

// Requests user B makes, by route. A status is asserted where the route answers about a particular row.
type Attempt = [route: string, path: () => string, body?: () => unknown, status?: number];
const ATTEMPTS: Attempt[] = [
  ["GET /api/today", () => `/today?date=${D}`, undefined, 200],
  ["GET /api/history", () => `/history?from=2031-03-01&to=${D}`, undefined, 200],
  ["GET /api/history", () => `/history?from=2031-03-01&to=${D}&only=sessions`, undefined, 200],
  ["GET /api/load", () => `/load?date=${D}`, undefined, 200],
  ["GET /api/weights", () => `/weights?from=2031-03-01&to=${D}`, undefined, 200],
  ["GET /api/checkins/:date", () => `/checkins/${D}`, undefined, 404],
  ["DELETE /api/checkins/:date", () => `/checkins/${D}`, undefined, 200],
  ["PUT /api/checkins/:date", () => `/checkins/${D}`, () => ({ drinks: 0 }), 200],
  ["PUT /api/checkins/:date", () => `/checkins/${D}`, () => ({ injuries: [{ injury_id: ids.injury, pain: 9, trend: "gone" }] }), 404],
  ["GET /api/sessions/:id", () => `/sessions/${ids.session}`, undefined, 404],
  ["PUT /api/sessions/:id", () => `/sessions/${ids.session}`, () => session({ rpe: 1, benchmarks: [{ name: "other", value: "1" }] }), 404],
  ["DELETE /api/sessions/:id", () => `/sessions/${ids.session}`, undefined, 200],
  ["POST /api/sessions", () => "/sessions", () => session({ plan_id: ids.plan }), 400],
  ["POST /api/sessions/:id/warmup", () => `/sessions/${ids.session}/warmup`, undefined, 404],
  ["GET /api/gyms", () => "/gyms", undefined, 200],
  ["GET /api/locations", () => "/locations", undefined, 200],
  ["POST /api/hangs", () => "/hangs", () => hang({ completed_reps: 0 }), 200],
  ["PATCH /api/hangs/by-key/:key/session", () => "/hangs/by-key/hang-key/session", () => ({ rpe: 1 }), 404],
  ["DELETE /api/hangs/by-key/:key/session", () => "/hangs/by-key/hang-key/session", undefined, 200],
  ["POST /api/hangs/by-key/:key/done", () => "/hangs/by-key/hang-key/done", undefined, 200],
  ["PUT /api/hangs/by-key/:key/warmup", () => "/hangs/by-key/hang-key/warmup", () => ({ warmup: false }), 404],
  ["DELETE /api/hangs/:id", () => `/hangs/${ids.hang}`, undefined, 200],
  ["GET /api/presets", () => "/presets", undefined, 200],
  ["PUT /api/presets/:id", () => `/presets/${ids.preset}`, () => ({ name: "other", prep_s: 1, on_s: 1, off_s: 1, reps: 1, sets: 1, set_rest_s: 1 }), 200],
  ["DELETE /api/presets/:id", () => `/presets/${ids.preset}`, undefined, 200],
  ["POST /api/presets", () => "/presets", () => ({ name: "B preset", prep_s: 1, on_s: 1, off_s: 1, reps: 1, sets: 1, set_rest_s: 1 }), 200],
  ["GET /api/session-notes", () => "/session-notes", undefined, 200],
  ["GET /api/injuries", () => "/injuries", undefined, 200],
  ["POST /api/injuries", () => "/injuries", () => ({ body_part: "wrist", started_on: D, session_id: ids.session }), 404],
  ["POST /api/injuries/:id/updates", () => `/injuries/${ids.injury}/updates`, () => ({ date: D, pain: 9 }), 404],
  ["PUT /api/injuries/:id", () => `/injuries/${ids.injury}`, () => ({ body_part: "other", started_on: D }), 404],
  ["DELETE /api/injuries/:id", () => `/injuries/${ids.injury}`, undefined, 404],
  ["DELETE /api/injuries/:id/updates/:date", () => `/injuries/${ids.injury}/updates/${D}`, undefined, 404],
  ["POST /api/injuries/:id/resolve", () => `/injuries/${ids.injury}/resolve`, () => ({ date: D }), 404],
  ["POST /api/injuries/:id/reopen", () => `/injuries/${ids.resolved}/reopen`, () => ({}), 404],
  ["GET /api/plan", () => `/plan?from=2031-03-01&today=${D}`, undefined, 200],
  ["PUT /api/plan/:id/status", () => `/plan/${ids.plan}/status`, () => ({ status: "skipped" }), 404],
  ["DELETE /api/plan/:id", () => `/plan/${ids.plan}`, undefined, 200],
  ["POST /api/plan", () => "/plan", () => ({ date: D, title: "B plan" }), 200],
  ["PUT /api/coach/questions/:id", () => `/coach/questions/${ids.question}`, () => ({ skip: true }), 404],
  ["GET /api/coach/notes", () => "/coach/notes", undefined, 200],
  ["POST /api/coach/notes", () => "/coach/notes", () => ({ text: "B note" }), 200],
  ["GET /api/coach/runs", () => "/coach/runs", undefined, 200],
  ["GET /api/coach/connector", () => "/coach/connector", undefined, 200],
  ["GET /api/coach/connector/url", () => "/coach/connector/url", undefined, 200],
  ["GET /api/coach/routines", () => "/coach/routines", undefined, 200],
  ["GET /api/coach/routine-setup", () => "/coach/routine-setup", undefined, 200],
  ["POST /api/coach/routines/:name/run", () => "/coach/routines/review/run", undefined, 400],
  ["POST /api/coach/routine-setup/test", () => "/coach/routine-setup/test", undefined, 400],
  ["DELETE /api/coach/routine-setup", () => "/coach/routine-setup", undefined, 200],
  ["PUT /api/coach/routine-setup", () => "/coach/routine-setup", () => ({ url: "https://api.anthropic.com/v1/claude_code/routines/trig_beta1/fire", token: "beta" }), 400],
  ["PUT /api/coach/enabled", () => "/coach/enabled", () => ({ enabled: false }), 200],
  ["PUT /api/coach/climbing-days", () => "/coach/climbing-days", () => ({ days: [] }), 400],
  ["GET /api/feedback", () => "/feedback", undefined, 200],
  ["GET /api/feedback/waiting", () => "/feedback/waiting", undefined, 200],
  ["PUT /api/feedback/:id", () => `/feedback/${ids.feedback}`, () => ({ text: "other" }), 404],
  ["DELETE /api/feedback/:id", () => `/feedback/${ids.feedback}`, undefined, 404],
  ["POST /api/feedback/:id/review", () => `/feedback/${ids.feedback}/review`, () => ({ decision: "reject" }), 403],
  ["POST /api/feedback", () => "/feedback", () => ({ text: "B feedback" }), 200],
  ["GET /api/benchmarks", () => "/benchmarks", undefined, 200],
  ["DELETE /api/benchmarks/:id", () => `/benchmarks/${ids.benchmark}`, undefined, 200],
  ["POST /api/benchmarks", () => "/benchmarks", () => ({ date: D, name: "B test", value: 2 }), 200],
  ["GET /api/setup", () => "/setup", undefined, 200],
  ["GET /api/about", () => "/about", undefined, 200],
  ["GET /api/profile", () => "/profile", undefined, 200],
  ["PUT /api/profile", () => "/profile", () => ({ name: "B climber" }), 200],
  ["GET /api/export", () => "/export", undefined, 200],
  ["GET /api/export", () => "/export?format=csv&table=sessions", undefined, 200],
];

describe("a second user", () => {
  it("cannot read, change or delete the first user's rows on any route", async () => {
    const before = snapshot(A);
    user = B;
    for (const [route, path, body, status] of ATTEMPTS) {
      resetCooldowns();
      const r = await send(route.split(" ")[0], path(), body?.());
      expect(r.status, `${route} ${path()} ${JSON.stringify(r.body)}`).toBe(status);
      expect(JSON.stringify(r.body), `${route} returned the other user's data`).not.toContain(MARK);
      expect(snapshot(A), `${route} changed the other user's rows`).toEqual(before);
    }
  });

  it("is tried on every REST route", () => {
    const routes = new Set(app.routes.filter((r) => r.path.startsWith("/api/") && r.method !== "ALL").map((r) => `${r.method} ${r.path}`));
    expect([...routes].filter((r) => !ATTEMPTS.some(([tried]) => tried === r))).toEqual([]);
  });

  it("sees only its own numbers in today, history, load, readiness and the week summary", async () => {
    user = B;
    const today = await ok(send("GET", `/today?date=${D}`));
    expect(today).toMatchObject({ checkin: null, last_checkin: null, plan: [], coach_notes: [], sessions: [], injuries: [] });
    const history = await ok(send("GET", `/history?from=2031-03-01&to=${D}`));
    expect(history).toMatchObject({ sessions: [], checkins: [], hangs: [] });

    await ok(send("POST", "/sessions", session({ duration_min: 10, rpe: 2 })));
    const own = await ok(send("GET", `/today?date=${D}`));
    user = A;
    const theirs = await ok(send("GET", `/today?date=${D}`));
    expect(own.load.weeks.at(-1)).not.toEqual(theirs.load.weeks.at(-1));
    expect(own.week).not.toEqual(theirs.week);
    expect(own.sessions).toHaveLength(1);
    expect(own.readiness).not.toEqual(theirs.readiness); // the first user's injury is not the second's
  });

  it("#157 gets colour slots for its own gyms only, counted from its own first", async () => {
    const url = `/history?from=2031-03-01&to=${D}`;
    const first = (await ok(send("GET", url))).gym_colors;
    expect(first.map((c: any) => [c.gym_key, c.slot])).toEqual([[`${MARK} gym`, 0], [`${MARK} crag`, 1]]);
    user = B;
    expect((await ok(send("GET", url))).gym_colors).toEqual([]);
    await ok(send("POST", "/sessions", session({ gym: `${MARK} gym` })));
    expect((await ok(send("GET", url))).gym_colors).toEqual([{ outdoor: 0, gym_key: `${MARK} gym`, slot: 0 }]);
    expect((await ok(send("GET", "/export"))).tables.gym_colors).toHaveLength(1);
    user = A;
    expect((await ok(send("GET", url))).gym_colors).toEqual(first);
  });

  it("gets only its own sessions and check-ins on the load page", async () => {
    const theirs = await ok(send("GET", `/load?date=${D}`));
    expect(theirs.rows).not.toEqual([]);
    expect(theirs.checkins).not.toEqual([]);
    user = B;
    expect(await ok(send("GET", `/load?date=${D}`))).toEqual({ today: D, rows: [], first_session_date: null, checkins: [] });
    await ok(send("POST", "/sessions", session({ duration_min: 10, rpe: 2 })));
    const own = await ok(send("GET", `/load?date=${D}`));
    expect(own.rows).toEqual([{ date: D, type: "boulder", load: 20, tags: null }]);
    expect(own.first_session_date).toBe(D);
  });

  it("can use the same Idempotency-Keys without colliding, and a replay still stores nothing twice", async () => {
    user = B;
    const writes: [string, unknown, string][] = [
      ["/sessions", session(), "same-key"],
      ["/hangs", hang(), "hang-key"],
      ["/injuries", { body_part: "wrist", started_on: D }, "injury-key"],
      ["/coach/notes", { text: "B note" }, "note-key"],
      ["/feedback", { text: "B feedback" }, "feedback-key"],
    ];
    const before = snapshot(A);
    for (const [path, body, key] of writes) {
      const first = await ok(send("POST", path, body, key));
      const again = await ok(send("POST", path, body, key));
      expect(again.id, path).toBe(first.id);
    }
    expect(snapshot(A)).toEqual(before);
    const count = (table: string) => Number(t.rows(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ${B}`)[0].n);
    expect([count("sessions"), count("hang_logs"), count("injuries"), count("climber_notes"), count("app_feedback")]).toEqual([2, 1, 1, 1, 0]);
    // the second user's feedback is stored once, with the owner
    expect(t.rows(`SELECT user_id, text FROM app_feedback WHERE source_instance = 'user:${B}'`)).toEqual([{ user_id: A, text: "B feedback" }]);
  });

  it("gets an export of its own rows only", async () => {
    user = B;
    await ok(send("PUT", "/profile", { name: "B climber" }));
    const file = await ok(send("GET", "/export"));
    expect(Object.keys(file.tables)).not.toContain("users");
    expect(Object.keys(file.tables)).not.toContain("_routine_secrets");
    const rows = Object.values(file.tables).flat() as { user_id: number }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.user_id === B)).toBe(true);
    // an empty table still gets its header row
    const csv = await ok(send("GET", "/export?format=csv&table=sessions"));
    expect(csv).toMatch(/^id,date,type,/);
    expect(csv.trim().split("\r\n")).toHaveLength(1);
  });
});
