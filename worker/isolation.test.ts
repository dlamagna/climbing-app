// Isolation safety net for the shared database (#192): no link between rows ever crosses users (item 4), and two
// users sending the same client keys never see or replay each other's writes (item 5). Made-up data only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetCooldowns } from "./routines";
import { APP_TOKEN, MCP_TOKEN, addUser, migratedSqlite, polyfillTimingSafeEqual, testApp, type Reply, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const A = 1;
const B = 2;
type User = typeof A | typeof B;
const D = "2020-03-10";
const MARK = "alpha"; // in every piece of text user A writes
const NOBODY = 999_999; // an id no row has

// A sends the Worker secrets, B their own tokens.
let t: TestApp;
let tokens: ReturnType<typeof addUser>;
const tokenFor = (who: User, kind: "app" | "mcp") => (who === B ? tokens[kind] : kind === "app" ? APP_TOKEN : MCP_TOKEN);

beforeEach(() => {
  resetCooldowns();
  t = testApp();
  tokens = addUser(t.sqlite, B);
  t.sqlite.exec(`INSERT INTO profile (key, value, user_id) VALUES ('coach_enabled', 'on', ${A}), ('coach_enabled', 'on', ${B})`);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const send = (who: User, method: string, path: string, body?: unknown, key?: string): Promise<Reply> =>
  t.send(method, `/api${path}`, { body, key, token: tokenFor(who, "app") });

async function ok(r: Promise<Reply>): Promise<any> {
  const reply = await r;
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body;
}

async function tool(who: User, name: string, args: Record<string, unknown> = {}) {
  const { body } = await t.send("POST", "/mcp", {
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    token: tokenFor(who, "mcp"),
  });
  return { isError: body.result?.isError === true, text: (body.result?.content[0].text ?? body.error?.message) as string };
}

const session = (over: Record<string, unknown> = {}) => ({ date: D, type: "boulder", duration_min: 60, rpe: 6, ...over });
const hang = (over: Record<string, unknown> = {}) => ({
  date: D, preset: "Test hangs", on_s: 10, off_s: 3, reps: 5, sets: 2, set_rest_s: 120, completed_reps: 10, duration_min: 8, ...over,
});

// --- item 4: links between rows --------------------------------------------------------------------

// Every column that holds another row's id. A new one must be added here, with a test that tries to cross it.
const LINKS = [
  { table: "benchmarks", column: "session_id", target: "sessions" },
  { table: "coach_questions", column: "run_id", target: "coach_runs" },
  { table: "injuries", column: "session_id", target: "sessions" },
  { table: "injury_updates", column: "injury_id", target: "injuries" },
  { table: "routine_starts", column: "session_id", target: "sessions" }, // no foreign key: sessions get deleted
  { table: "sessions", column: "plan_id", target: "plan" },
] as const;

// Rows whose link ends at another user's row.
const crossed = () =>
  LINKS.flatMap(({ table, column, target }) =>
    t
      .rows(`SELECT r.rowid AS row, r.user_id FROM ${table} r JOIN ${target} x ON x.id = r.${column} WHERE x.user_id <> r.user_id`)
      .map((r) => ({ table, column, ...r })),
  );
const linked = (table: string, column: string, userId: number) =>
  t.rows(`SELECT ${column} AS id FROM ${table} WHERE user_id = ? AND ${column} IS NOT NULL ORDER BY rowid`, userId).map((r) => r.id);

describe("the links between rows", () => {
  it("are all listed: every foreign key and every *_id column", () => {
    const db = migratedSqlite();
    const all = (sql: string) => db.prepare(sql).all() as Record<string, string>[];
    const tables = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
    const found = new Set<string>();
    for (const table of tables) {
      for (const fk of all(`PRAGMA foreign_key_list(${table})`)) found.add(`${table}.${fk.from} -> ${fk.table}`);
      for (const { name } of all(`PRAGMA table_info(${table})`)) {
        const listed = LINKS.find((l) => l.table === table && l.column === name);
        if (name.endsWith("_id") && name !== "user_id" && name !== "client_id") found.add(`${table}.${name} -> ${listed?.target ?? "?"}`);
      }
    }
    expect([...found].sort()).toEqual(LINKS.map((l) => `${l.table}.${l.column} -> ${l.target}`).sort());
  });
});

describe("a link to another user's row", () => {
  let ids: Record<"session" | "plan" | "injury" | "run", number>;
  let own: Record<"session" | "plan" | "injury", number>;

  beforeEach(async () => {
    await ok(send(A, "POST", "/plan", { date: D, title: `${MARK} plan` }));
    const plan = Number(t.rows(`SELECT id FROM plan WHERE user_id = ${A}`)[0].id);
    const s = (await ok(send(A, "POST", "/sessions", session({ notes: `${MARK} notes`, gym: `${MARK} gym`, plan_id: plan, benchmarks: [{ name: `${MARK} lift`, value: "20" }] })))).id;
    const injury = (await ok(send(A, "POST", "/injuries", { body_part: `${MARK} finger`, started_on: D, pain: 3, session_id: s }))).id;
    expect((await tool(A, "record_coach_run", { outcome: "no_change" })).isError).toBe(false);
    ids = { session: s, plan, injury, run: Number(t.rows(`SELECT id FROM coach_runs WHERE user_id = ${A}`)[0].id) };
    await ok(send(B, "POST", "/plan", { date: D, title: "B plan" }));
    own = {
      plan: Number(t.rows(`SELECT id FROM plan WHERE user_id = ${B}`)[0].id),
      session: (await ok(send(B, "POST", "/sessions", session()))).id,
      injury: (await ok(send(B, "POST", "/injuries", { body_part: "wrist", started_on: D }))).id,
    };
  });

  const SNAPSHOT = ["sessions", "injuries", "injury_updates", "benchmarks", "plan", "checkins"];
  const snapshot = () => Object.fromEntries(SNAPSHOT.map((table) => [table, t.rows(`SELECT * FROM ${table} ORDER BY rowid`)]));

  // Each write by B that takes an id, given the id to link to.
  type Write = (id: number) => Promise<{ refused: boolean; accepted: boolean; reply: string }>;
  const rest = (method: string, path: () => string, body: (id: number) => unknown, at?: (id: number) => string): Write => async (id) => {
    const r = await send(B, method, at ? at(id) : path(), body(id));
    return { refused: r.status === 400 || r.status === 404, accepted: r.status === 200, reply: `${r.status} ${JSON.stringify(r.body)}` };
  };
  const mcp = (name: string, args: (id: number) => Record<string, unknown>): Write => async (id) => {
    const r = await tool(B, name, args(id));
    return { refused: r.isError, accepted: !r.isError, reply: r.text };
  };
  const WRITES: [string, keyof typeof ids, Write][] = [
    ["POST /sessions plan_id", "plan", rest("POST", () => "/sessions", (id) => session({ plan_id: id }))],
    ["PUT own session plan_id", "plan", rest("PUT", () => `/sessions/${own.session}`, (id) => session({ plan_id: id }))],
    ["log_session plan_id", "plan", mcp("log_session", (id) => ({ ...session(), plan_id: id }))],
    ["update_session plan_id", "plan", mcp("update_session", (id) => ({ id: own.session, plan_id: id }))],
    ["POST /injuries session_id", "session", rest("POST", () => "/injuries", (id) => ({ body_part: "toe", started_on: D, session_id: id }))],
    ["report_injury session_id", "session", mcp("report_injury", (id) => ({ body_part: "toe", session_id: id }))],
    ["POST /injuries/:id/updates", "injury", rest("POST", () => "", () => ({ date: D, pain: 9 }), (id) => `/injuries/${id}/updates`)],
    ["PUT /checkins injuries", "injury", rest("PUT", () => "/checkins/2020-03-11", (id) => ({ injuries: [{ injury_id: id, pain: 9 }] }))],
    ["add_injury_update", "injury", mcp("add_injury_update", (id) => ({ injury_id: id, pain: 9, date: D }))],
  ];

  it.each(WRITES)("is refused like an id nobody has: %s", async (_, target, write) => {
    const before = snapshot();
    const theirs = await write(ids[target]);
    const nobodys = await write(NOBODY);
    expect(theirs.refused, theirs.reply).toBe(true);
    // Same answer, so guessing ids does not show which ones exist.
    expect(theirs.reply.replaceAll(String(ids[target]), "N")).toBe(nobodys.reply.replaceAll(String(NOBODY), "N"));
    // The check-in itself may be saved before its injuries are refused; nothing else is.
    const after = snapshot();
    expect({ ...after, checkins: [] }).toEqual({ ...before, checkins: [] });
    expect(crossed()).toEqual([]);
    // Positive control: the same write with B's own id goes through, so the refusal was about whose row it is.
    const mine = await write(own[target]);
    expect(mine.accepted, mine.reply).toBe(true);
  });

  it("is not made by a new session's quick-added injury and test results", async () => {
    await ok(send(B, "POST", "/sessions", session({ new_injury: { body_part: "toe" }, benchmarks: [{ name: `${MARK} lift`, value: "1" }] }), "quick"));
    await ok(send(B, "PUT", `/sessions/${own.session}`, session({ new_injury: { body_part: "heel" }, benchmarks: [{ name: `${MARK} lift`, value: "2" }] })));
    expect(linked("injuries", "session_id", B)).toHaveLength(2);
    expect(linked("benchmarks", "session_id", B)).toHaveLength(2);
    expect(linked("injuries", "session_id", A)).toEqual([ids.session]);
    expect(linked("benchmarks", "session_id", A)).toEqual([ids.session]);
    expect(crossed()).toEqual([]);
  });

  it("is not made between a coach question and another user's review run", async () => {
    expect((await tool(B, "ask_question", { question: "First?" })).isError).toBe(false);
    expect(linked("coach_questions", "run_id", B)).toEqual([]); // B has no run yet, and A's is not used
    expect((await tool(B, "record_coach_run", { outcome: "no_change" })).isError).toBe(false);
    expect((await tool(B, "ask_question", { question: "Second?" })).isError).toBe(false);
    const run = Number(t.rows(`SELECT id FROM coach_runs WHERE user_id = ${B}`)[0].id);
    expect(run).not.toBe(ids.run);
    expect(linked("coach_questions", "run_id", B)).toEqual([run]);
    expect(crossed()).toEqual([]);
  });

  it("is not made by an automatic review start", async () => {
    for (const who of [A, B] as const) {
      resetCooldowns();
      await ok(send(who, "PUT", "/coach/routine-setup", { url: `https://api.anthropic.com/v1/claude_code/routines/trig_test${who}/fire`, token: "test-token" }));
      const { id } = await ok(send(who, "POST", "/sessions", session()));
      // Saving the trigger is a write too, so it may already have started a review for an earlier session.
      await vi.waitFor(() => expect(linked("routine_starts", "session_id", who)).toContain(id));
    }
    expect(crossed()).toEqual([]);
  });

  it("shows nothing of the other user's row, even if one is in the database", async () => {
    // Planted straight into SQLite: no request can write these (above).
    t.sqlite.exec(
      `UPDATE sessions SET plan_id = ${ids.plan} WHERE id = ${own.session};
       UPDATE injuries SET session_id = ${ids.session} WHERE id = ${own.injury};
       INSERT INTO injury_updates (injury_id, date, pain, note, user_id) VALUES (${ids.injury}, '2020-03-09', 9, 'planted', ${B});
       INSERT INTO benchmarks (date, name, value, session_id, user_id) VALUES ('${D}', 'planted', '1', ${ids.session}, ${B});
       INSERT INTO coach_questions (question, expires_on, run_id, user_id) VALUES ('planted?', '2031-03-20', ${ids.run}, ${B});`,
    );
    expect(crossed().map((c) => `${c.table}.${c.column}`)).toEqual([
      "benchmarks.session_id", "coach_questions.run_id", "injuries.session_id", "injury_updates.injury_id", "sessions.plan_id",
    ]);
    const paths = [
      `/today?date=${D}`, `/history?from=2020-03-01&to=${D}`, "/injuries", `/plan?from=2020-03-01&today=${D}`,
      `/sessions/${own.session}`, "/benchmarks", "/session-notes", "/coach/runs", "/export",
    ];
    for (const path of paths) expect(JSON.stringify(await ok(send(B, "GET", path))), path).not.toContain(MARK);
    for (const name of ["get_overview", "start_daily_review"]) {
      const r = await tool(B, name, name === "get_overview" ? { date: D } : {});
      expect(r.isError, r.text).toBe(false);
      expect(r.text, name).not.toContain(MARK);
    }
    // Nor does the planted row show up for the user it points at.
    for (const path of [`/today?date=${D}`, "/injuries", `/sessions/${ids.session}`, "/benchmarks"]) {
      expect(JSON.stringify(await ok(send(A, "GET", path))), path).not.toContain("planted");
    }
  });
});

describe("a timer run and its session, paired by client key", () => {
  const sessions = (userId: number) => t.rows(`SELECT client_id, rpe, duration_min FROM sessions WHERE user_id = ? ORDER BY id`, userId);
  const warmups = (userId: number) => t.rows(`SELECT warmup FROM hang_logs WHERE user_id = ? ORDER BY id`, userId).map((r) => r.warmup);

  it("never pairs a session with another user's run", async () => {
    await ok(send(A, "POST", "/hangs", hang(), "run-a"));
    await ok(send(B, "POST", "/sessions", session({ type: "hangboard" })));
    const before = sessions(A);
    const own = Number(t.rows(`SELECT id FROM sessions WHERE user_id = ${B}`)[0].id);
    const r = await send(B, "POST", `/sessions/${own}/warmup`); // A has a run that day, B has none
    expect(r.status, JSON.stringify(r.body)).toBe(400);
    expect((await send(B, "PUT", "/hangs/by-key/run-a/warmup", { warmup: false })).status).toBe(404);
    expect(warmups(A)).toEqual([0]);
    expect(sessions(A)).toEqual(before);
  });

  it("does not start a run with the effort another user picked for the same preset", async () => {
    await ok(send(A, "POST", "/hangs", hang(), "run-a"));
    const fresh = sessions(A)[0].rpe;
    await ok(send(A, "PATCH", "/hangs/by-key/run-a/session", { rpe: fresh === 10 ? 1 : 10 }));
    await ok(send(B, "POST", "/hangs", hang(), "run-b"));
    expect(sessions(B)[0].rpe).toBe(fresh);
  });
});

// --- item 5: the same keys from two users ------------------------------------------------------------

describe("the same Idempotency-Key from two users", () => {
  const text = (who: User) => (who === A ? MARK : "bravo");
  // Each keyed write of the app, including those that derive further keys from the one sent.
  const WRITES: [string, string, (who: User) => unknown][] = [
    ["POST", "/sessions", (who) => session({ notes: text(who), new_injury: { body_part: text(who) } })],
    ["POST", "/sessions", (who) => session({ notes: text(who), parts: [{ type: "boulder", duration_min: 20 }, { type: "lead", duration_min: 20 }] })],
    ["POST", "/hangs", (who) => hang({ notes: text(who) })],
    ["POST", "/injuries", (who) => ({ body_part: text(who), started_on: D })],
    ["PUT", `/checkins/${D}`, (who) => ({ note: text(who), new_injuries: [{ body_part: text(who) }] })],
    ["POST", "/coach/notes", (who) => ({ text: text(who) })],
    ["POST", "/feedback", (who) => ({ text: text(who) })],
  ];
  const TABLES = ["sessions", "hang_logs", "injuries", "checkins", "climber_notes", "app_feedback"];
  const stored = () => Object.fromEntries(TABLES.map((table) => [table, t.rows(`SELECT * FROM ${table} ORDER BY rowid`)]));
  // A replayed check-in saves the same values again and may move updated_at, which SQLite's clock sets.
  const withoutSaveTimes = (all: ReturnType<typeof stored>) => ({ ...all, checkins: all.checkins.map((r) => ({ ...r, updated_at: null })) });
  const writeAll = async (who: User) => {
    const replies = [];
    for (const [n, [method, path, body]] of WRITES.entries()) replies.push(await ok(send(who, method, path, body(who), `key-${n}`)));
    return replies;
  };

  it.each([[A, B], [B, A]] as const)("stores both writes and replays only the sender's own (user %i first)", async (first, second) => {
    const one = await writeAll(first);
    const afterOne = stored();
    const two = await writeAll(second);
    const both = stored();
    // Nothing of the first user's changed, and the second added as many rows again.
    for (const table of TABLES) {
      expect(both[table].slice(0, afterOne[table].length), table).toEqual(afterOne[table]);
      expect(both[table], table).toHaveLength(2 * afterOne[table].length);
    }
    one.forEach((reply, n) => {
      if (reply.id !== undefined) expect(two[n].id, `${WRITES[n][0]} ${WRITES[n][1]}`).not.toBe(reply.id);
    });
    for (const who of [first, second]) {
      const other = who === A ? B : A;
      const replies = await writeAll(who);
      expect(replies).toEqual(who === first ? one : two);
      expect(JSON.stringify(replies)).not.toContain(text(other));
    }
    expect(withoutSaveTimes(stored())).toEqual(withoutSaveTimes(both));
  });

  it("acts only on the sender's own run through the by-key routes", async () => {
    await ok(send(A, "POST", "/hangs", hang(), "shared"));
    await ok(send(B, "POST", "/hangs", hang(), "shared"));
    const rows = (userId: number) => ({
      sessions: t.rows("SELECT * FROM sessions WHERE user_id = ?", userId),
      hangs: t.rows("SELECT * FROM hang_logs WHERE user_id = ?", userId),
    });
    const theirs = rows(A);
    await ok(send(B, "PATCH", "/hangs/by-key/shared/session", { rpe: 1 }));
    expect(rows(B).sessions.map((s) => s.rpe)).toEqual([1]);
    await ok(send(B, "PUT", "/hangs/by-key/shared/warmup", { warmup: true }));
    expect(rows(B).sessions).toEqual([]);
    await ok(send(B, "PUT", "/hangs/by-key/shared/warmup", { warmup: false, duration_min: 5 }));
    await ok(send(B, "DELETE", "/hangs/by-key/shared/session"));
    expect(rows(B).hangs.map((h) => h.warmup)).toEqual([1]);
    expect(rows(A)).toEqual(theirs);
  });
});
