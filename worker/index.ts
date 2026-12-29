import { Hono, type Context, type Next } from "hono";
import {
  type Env,
  type UserEnv,
  addDays,
  activeInjuries,
  getPlan,
  getProfile,
  history,
  insertSession,
  knownGyms,
  loadPageView,
  loadStats,
  moveCheckin,
  resolveGym,
  sessionBenchmarkStmts,
  setPlan,
  sessionsBetween,
  setPlanStatus,
  todayIn,
  todayView,
  updateProfile,
  updateSession,
  upsertCheckin,
} from "./db";
import { parseExpectedBenchmarks, sessionBenchmarkWrites } from "./benchmarks";
import { addClimberNote, addFeedback, answerQuestion, coachActivity, countWaitingFeedback, deleteFeedback, editFeedback, listClimberNotes, listFeedback, reviewFeedback, setClimbingDays } from "./coach";
import { COACH_OFF_MESSAGE, coachEnabled, setCoachEnabled } from "./coachSwitch";
import { connectorUrl, connectorUsed } from "./connector";
import { BadRequest, Forbidden, NotFound } from "./errors";
import { deployedEpoch, withIssueStatus } from "./github";
import { feedbackService, memberFeedback, memberFeedbackRows, ownerRows, unwrap } from "./sharedFeedback";
import { isRoutineName, reviewSource, routinesAvailable } from "./routines";
import { removeTrigger, saveTrigger } from "./routineSecrets";
import { autoStartStatus, startAfterWrite, startFromApp } from "./autoStart";
import { buildExport, exportFilename, toCsv, userTables, exportOrder } from "./export";
import {
  type InjuryUpdate,
  type NewInjury,
  addInjuryUpdate,
  checkUpdateDate,
  injuryUpdateStmts,
  deleteInjury,
  deleteInjuryUpdate,
  editInjury,
  parseInjuryEdit,
  insertInjury,
  requireInjuries,
  parseInjuryReport,
  parseInjuryUpdate,
  parseNewInjury,
  reopenInjury,
  reportInjury,
  resolveInjury,
} from "./injuries";
import { tagsColumn, tagsError } from "./tags";
import { handleMcp } from "./mcp";
import { GYM_MESSAGE, isGymInput } from "./gyms";
import { gymColors } from "./gymColors";
import { deleteSession, outdoorColumn, outdoorError } from "./sessions";
import { parseParts, partsCheckType, partsTotal, splitSession } from "./sessionParts";
import { PLAN_STATUSES, isPlanStatus } from "./plan";
import { deleteTimerSession, insertTimerLog, markSessionWarmup, setTimerSessionRpe, setTimerWarmup } from "./timerLog";
import { isRpe } from "./timerSession";
import { isFresh } from "./setup";
import { OWNER_ID, isAppOwner, lastMigration, ownerDb, requestUser, tableColumns, userEnv } from "./requestDb";
import type { TokenKind } from "./users";
import { SCOPED_TABLES } from "./scoped";

type App = { Bindings: Env; Variables: { env: UserEnv } };
type C = Context<App>;


function bearer(c: C): string | undefined {
  return c.req.header("Authorization")?.replace(/^Bearer\s+/i, "");
}

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

function dateParam(c: C, name: string): string {
  const v = c.req.query(name) ?? c.req.param(name);
  if (!isDate(v)) throw new BadRequest(`${name} must be YYYY-MM-DD`);
  return v;
}

// Sent by the app's outbox so a replayed insert (response lost on bad signal) isn't stored twice.
const clientId = (c: C) => c.req.header("Idempotency-Key") || null;

async function sessionBody(c: C) {
  const s = await c.req.json<any>();
  // A mixed session (#108): parts gives the type and minutes, stored as one session per type.
  s.parts = badRequestOn(() => parseParts(s.parts));
  if (s.parts) {
    s.type = s.parts[0].type;
    s.duration_min = partsTotal(s.parts);
  }
  if (!isDate(s.date) || !s.type || !(s.duration_min > 0) || !(s.rpe >= 1 && s.rpe <= 10)) {
    throw new BadRequest("date, type, duration_min and rpe (1-10) are required");
  }
  if (s.plan_id != null && !Number.isInteger(s.plan_id)) throw new BadRequest("plan_id must be an integer");
  const checkType = s.parts ? partsCheckType(s.parts) : s.type;
  const tagError = tagsError(s.tags, checkType);
  if (tagError) throw new BadRequest(tagError);
  const outError = outdoorError(s.outdoor, checkType);
  if (outError) throw new BadRequest(outError);
  if (s.gym !== undefined && !isGymInput(s.gym)) throw new BadRequest(GYM_MESSAGE);
  if (s.new_injury) parseNewInjury(s.new_injury);
  s.benchmark_writes = badRequestOn(() => sessionBenchmarkWrites(s.benchmarks));
  s.tags = tagsColumn(s.tags); // missing tags clear them on edit, like the other optional fields
  s.outdoor = outdoorColumn(s.outdoor); // missing = indoors (also on edit)
  s.gym = await resolveGym(c.var.env.db, s.gym, s.outdoor === 1); // missing clears it on edit; known spelling reused (#48)
  return s;
}

// Turns a validation error from a pure helper into a 400.
function badRequestOn<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    throw new BadRequest((e as Error).message);
  }
}

// Results for the plan's expected benchmarks, entered below the session form.
async function sessionBenchmarks(c: C, s: any, sessionId: number) {
  const writes = s.benchmark_writes;
  if (writes.save.length || writes.clear.length) await c.var.env.db.batch(sessionBenchmarkStmts(c.var.env.db, sessionId, s.date, writes));
}

// An injury quick-added from the session log starts on the session's date, linked to it unless link is false.
async function sessionInjury(c: C, s: any, sessionId: number) {
  if (!s.new_injury) return;
  const key = clientId(c);
  await insertInjury(c.var.env.db, parseNewInjury(s.new_injury), s.date, s.new_injury.link === false ? null : sessionId, key).run();
}

const app = new Hono<App>();

app.onError((err, c) => {
  if (err instanceof BadRequest) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});

// After a successful write: a newly logged session starts the coach review, and the review's
// record_coach_run starts the issue worker (worker/autoStart.ts). Runs after the response, so it never slows
// down or fails the write. The timer's Save and close names its run, so that session starts it straight away.
const TIMER_DONE = /\/hangs\/by-key\/([^/]+)\/done$/;
const afterWrite = (c: C) => {
  if (c.req.method === "GET" || !c.res.ok) return;
  const timerKey = c.req.path.match(TIMER_DONE)?.[1];
  c.executionCtx.waitUntil(
    startAfterWrite(c.var.env, new Date(), timerKey ? decodeURIComponent(timerKey) : undefined).catch((e) =>
      console.error("auto start failed", e),
    ),
  );
};

// Which user a request acts for: set once, from its token. False: no active user has that token. An unknown, a
// deactivated and a wrong-kind token all get the same 401. There is no rate limit: tokens are long random values,
// too many to guess.
async function signIn(c: C, kind: TokenKind, token: string | undefined): Promise<boolean> {
  const user = await requestUser(c.env, kind, token);
  if (user) c.set("env", userEnv(c.env, user.id, user.isOwner));
  return !!user;
}

async function mcp(c: C, token: string | undefined) {
  if (!(await signIn(c, "mcp", token))) return c.text("Unauthorized", 401);
  c.res = await handleMcp(c.req.raw, c.var.env);
  afterWrite(c);
  return c.res;
}

// MCP: the token can go in the path (claude.ai connectors only take a URL) or as a bearer header.
app.all("/mcp/:token", (c) => mcp(c, c.req.param("token")));
app.all("/mcp", (c) => mcp(c, bearer(c)));

const api = new Hono<App>();

api.use("*", async (c: C, next: Next) => {
  if (!(await signIn(c, "app", bearer(c)))) return c.json({ error: "Unauthorized" }, 401);
  await next();
  afterWrite(c);
});

api.get("/today", async (c) => c.json(await todayView(c.var.env.db, dateParam(c, "date"))));

api.get("/history", async (c) => {
  const to = dateParam(c, "to");
  const from = dateParam(c, "from");
  // only=sessions: just the sessions (the calendar browsing older months needs nothing else).
  if (c.req.query("only") === "sessions") return c.json({ sessions: await sessionsBetween(c.var.env.db, from, to) });
  const [h, load, colors] = await Promise.all([history(c.var.env.db, from, to), loadStats(c.var.env.db, to, 8), gymColors(c.var.env.db)]);
  return c.json({ ...h, load, gym_colors: colors });
});

// The Load page (#173). Read-only: its what-if simulator runs in the app and saves nothing.
api.get("/load", async (c) => c.json(await loadPageView(c.var.env.db, dateParam(c, "date"))));

// Weigh-ins from check-ins over a range, oldest first (bodyweight chart on the Benchmarks page).
api.get("/weights", async (c) => {
  const { results } = await c.var.env.db.prepare(
    "SELECT date, weight_kg FROM checkins WHERE weight_kg IS NOT NULL AND date BETWEEN ? AND ? ORDER BY date",
  )
    .bind(dateParam(c, "from"), dateParam(c, "to"))
    .all();
  return c.json(results);
});

api.get("/checkins/:date", async (c) => {
  const row = await c.var.env.db.prepare("SELECT * FROM checkins WHERE date = ?").bind(dateParam(c, "date")).first();
  return row ? c.json(row) : c.json({ error: "Check-in not found" }, 404);
});

// The check-in also carries the day's injury follow-ups and any injuries quick-added from it,
// so the whole morning goes in one request (one outbox entry when offline).
// A body.date different from the path moves the check-in to that day. Moving onto a day that already
// has one needs overwrite: true, so a typo doesn't silently replace another morning's entry.
api.put("/checkins/:date", async (c) => {
  const date = dateParam(c, "date");
  const body = await c.req.json<any>();
  const to = body.date ?? date;
  if (!isDate(to)) throw new BadRequest("date must be YYYY-MM-DD");
  const updates: InjuryUpdate[] = (body.injuries ?? []).map(parseInjuryUpdate);
  const added: NewInjury[] = (body.new_injuries ?? []).map(parseNewInjury);
  if (to === date) {
    await upsertCheckin(c.var.env.db, date, body);
  } else {
    const taken = await c.var.env.db.prepare("SELECT 1 FROM checkins WHERE date = ?").bind(to).first();
    if (taken && !body.overwrite) return c.json({ error: "There's already a check-in on that day" }, 409);
    await moveCheckin(c.var.env.db, date, to, body);
  }
  await requireInjuries(c.var.env.db, updates.map((u) => u.injury_id));
  const key = clientId(c);
  const stmts = [
    ...updates.flatMap((u) => injuryUpdateStmts(c.var.env.db, to, u)),
    ...added.map((i, n) => insertInjury(c.var.env.db, i, to, null, key && `${key}:${n}`)),
  ];
  if (stmts.length) await c.var.env.db.batch(stmts);
  return c.json({ ok: true });
});

api.delete("/checkins/:date", async (c) => {
  await c.var.env.db.prepare("DELETE FROM checkins WHERE date = ?").bind(dateParam(c, "date")).run();
  return c.json({ ok: true });
});

// With parts (#108) one session per type; the first one carries the benchmarks and a quick-added injury.
api.post("/sessions", async (c) => {
  const s = await sessionBody(c);
  const key = clientId(c);
  const rows = s.parts ? splitSession(s, s.parts) : [s];
  const ids: number[] = [];
  for (const [n, row] of rows.entries()) ids.push(await insertSession(c.var.env.db, row, key && (n ? `${key}:part${n}` : key)));
  const id = ids[0];
  await sessionBenchmarks(c, s, id);
  await sessionInjury(c, s, id);
  return c.json(s.parts ? { id, ids } : { id });
});

// With the benchmark results entered with it, so editing shows them.
api.get("/sessions/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const row = await c.var.env.db.prepare("SELECT * FROM sessions WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Session not found" }, 404);
  const { results } = await c.var.env.db.prepare("SELECT name, value, unit FROM benchmarks WHERE session_id = ? ORDER BY id").bind(id).all();
  return c.json({ ...row, benchmarks: results });
});

api.put("/sessions/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const s = await sessionBody(c);
  if (s.parts) throw new BadRequest("parts is only for logging a new session; edit each type's session on its own");
  if (!(await updateSession(c.var.env.db, id, s))) return c.json({ error: "Session not found" }, 404);
  await sessionBenchmarks(c, s, id);
  await sessionInjury(c, s, id);
  return c.json({ ok: true });
});

// Gyms used so far, most recently used first, for the Log page's picker (#48).
api.get("/gyms", async (c) => c.json(await knownGyms(c.var.env.db)));
// Outdoor locations used so far, kept apart from gyms (#120).
api.get("/locations", async (c) => c.json(await knownGyms(c.var.env.db, true)));

api.delete("/sessions/:id", async (c) => {
  await deleteSession(c.var.env.db, Number(c.req.param("id")));
  return c.json({ ok: true });
});

// Also logs the run as a hangboard session (when the app sends duration_min), see worker/timerLog.ts.
api.post("/hangs", async (c) => {
  const h = await c.req.json<any>();
  if (!isDate(h.date)) throw new BadRequest("date is required");
  return c.json(await insertTimerLog(c.var.env.db, h, clientId(c)));
});

// The session logged with a timer run, addressed by the hang log's Idempotency-Key (works offline).
api.patch("/hangs/by-key/:key/session", async (c) => {
  const { rpe } = await c.req.json<any>();
  if (!isRpe(rpe)) throw new BadRequest("rpe (1-10) is required");
  const found = await setTimerSessionRpe(c.var.env.db, c.req.param("key"), rpe);
  return found ? c.json({ ok: true }) : c.json({ error: "Session not found" }, 404);
});

api.delete("/hangs/by-key/:key/session", async (c) => {
  await deleteTimerSession(c.var.env.db, c.req.param("key"));
  return c.json({ ok: true });
});

// The finished screen's warm-up / training choice (#50): {warmup: true} or {warmup: false, duration_min}.
// Save and close on the timer's finished screen, for a run kept as a training session: the climber is done
// with it, so its session can start the coach review (handled after the response, in afterWrite).
api.post("/hangs/by-key/:key/done", (c) => c.json({ ok: true }));

api.put("/hangs/by-key/:key/warmup", async (c) => {
  const { warmup, duration_min } = await c.req.json<any>();
  if (typeof warmup !== "boolean") throw new BadRequest("warmup must be true or false");
  const session = await setTimerWarmup(c.var.env.db, c.req.param("key"), warmup, duration_min);
  return c.json({ ok: true, session });
});

// History's "Mark as warm-up" on a hangboard session (#50).
api.post("/sessions/:id/warmup", async (c) => c.json(await markSessionWarmup(c.var.env.db, Number(c.req.param("id")))));

api.delete("/hangs/:id", async (c) => {
  await c.var.env.db.prepare("DELETE FROM hang_logs WHERE id = ?").bind(Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

const PRESET_FIELDS = ["name", "prep_s", "on_s", "off_s", "reps", "sets", "set_rest_s", "edge_mm", "grip", "added_kg", "notes", "sort"];
const presetValues = (p: Record<string, unknown>) => PRESET_FIELDS.map((f) => p[f] ?? (f === "sort" ? 0 : null));

api.get("/presets", async (c) => {
  const { results } = await c.var.env.db.prepare("SELECT * FROM timer_presets ORDER BY sort, id").all();
  return c.json(results);
});

api.post("/presets", async (c) => {
  const row = await c.var.env.db.prepare(
    `INSERT INTO timer_presets (${PRESET_FIELDS.join(", ")}) VALUES (${PRESET_FIELDS.map(() => "?").join(", ")}) RETURNING id`,
  )
    .bind(...presetValues(await c.req.json<any>()))
    .first<{ id: number }>();
  return c.json({ id: row!.id });
});

api.put("/presets/:id", async (c) => {
  await c.var.env.db.prepare(`UPDATE timer_presets SET ${PRESET_FIELDS.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`)
    .bind(...presetValues(await c.req.json<any>()), Number(c.req.param("id")))
    .run();
  return c.json({ ok: true });
});

api.delete("/presets/:id", async (c) => {
  await c.var.env.db.prepare("DELETE FROM timer_presets WHERE id = ?").bind(Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

// Session notes not linked to an injury yet, for "Review past notes" on the Injuries screen.
// The app runs the keyword matcher (src/painWords.ts) on them; nothing is created here.
api.get("/session-notes", async (c) => {
  const { results } = await c.var.env.db.prepare(
    `SELECT id, date, type, notes FROM sessions
     WHERE notes IS NOT NULL AND TRIM(notes) != ''
       AND id NOT IN (SELECT session_id FROM injuries WHERE session_id IS NOT NULL)
     ORDER BY date DESC, id DESC LIMIT 1000`,
  ).all();
  return c.json(results);
});

api.get("/injuries", async (c) => {
  const [active, { results: resolved }] = await Promise.all([
    activeInjuries(c.var.env.db),
    c.var.env.db.prepare("SELECT * FROM injuries WHERE resolved_on IS NOT NULL ORDER BY resolved_on DESC, id LIMIT 20").all(),
  ]);
  // Healed injuries carry their daily updates too, for the calendar and the edit form.
  for (const inj of resolved as { id: number; updates?: unknown }[]) {
    inj.updates = (
      await c.var.env.db.prepare(
        "SELECT date, pain, trend, stiffness, red_flags, note FROM injury_updates WHERE injury_id = ? ORDER BY date DESC, id DESC LIMIT 60",
      ).bind(inj.id).all()
    ).results;
  }
  return c.json({ active, resolved });
});

// Can be backdated, and with resolved_on an injury that has already healed is recorded in one go.
// session_id links it to the session it happened in (e.g. added from an old session note).
// Validation and queries are shared with the MCP tools (worker/injuries.ts).
api.post("/injuries", async (c) => {
  return c.json(await reportInjury(c.var.env.db, parseInjuryReport(await c.req.json<any>()), clientId(c)));
});

// One update per injury per day: re-rating the same day replaces the earlier one.
api.post("/injuries/:id/updates", async (c) => {
  const u = await c.req.json<any>();
  const date = checkUpdateDate(u.date);
  await addInjuryUpdate(c.var.env.db, date, parseInjuryUpdate({ ...u, injury_id: Number(c.req.param("id")) }));
  return c.json({ ok: true });
});

// Corrects an injury filed wrongly: area, side, description and both dates (clearing resolved_on reopens it).
api.put("/injuries/:id", async (c) => {
  await editInjury(c.var.env.db, Number(c.req.param("id")), parseInjuryEdit(await c.req.json<any>()));
  return c.json({ ok: true });
});

api.delete("/injuries/:id", async (c) => {
  await deleteInjury(c.var.env.db, Number(c.req.param("id")));
  return c.json({ ok: true });
});

api.delete("/injuries/:id/updates/:date", async (c) => {
  await deleteInjuryUpdate(c.var.env.db, Number(c.req.param("id")), checkUpdateDate(c.req.param("date")));
  return c.json({ ok: true });
});

// date may be in the past (healed a while ago), but not before the injury started.
api.post("/injuries/:id/resolve", async (c) => {
  const { date } = await c.req.json<any>();
  await resolveInjury(c.var.env.db, Number(c.req.param("id")), checkUpdateDate(date));
  return c.json({ ok: true });
});

// Makes a healed injury active again; undo_date also drops that day's "gone" update (undo toast).
api.post("/injuries/:id/reopen", async (c) => {
  const { undo_date } = await c.req.json<any>();
  await reopenInjury(c.var.env.db, Number(c.req.param("id")), undo_date);
  return c.json({ ok: true });
});

// Entries carry status, auto_status, session_id and flags (worker/plan.ts). `today` is the phone's date;
// app versions that don't send it get today in the profile's timezone.
api.get("/plan", async (c) => {
  const from = dateParam(c, "from");
  const today = c.req.query("today") ? dateParam(c, "today") : todayIn((await getProfile(c.var.env.db)).timezone);
  return c.json((await getPlan(c.var.env.db, from, c.req.query("to") ?? addDays(from, 27), today)).entries);
});

// One-tap status from Plan / Today; status null goes back to automatic.
api.put("/plan/:id/status", async (c) => {
  const { status } = await c.req.json<any>();
  if (status !== null && !isPlanStatus(status)) throw new BadRequest(`status must be null or one of ${PLAN_STATUSES}`);
  const found = await setPlanStatus(c.var.env.db, Number(c.req.param("id")), status);
  return found ? c.json({ ok: true }) : c.json({ error: "Plan entry not found" }, 404);
});

api.post("/plan", async (c) => {
  const e = await c.req.json<any>();
  if (!isDate(e.date) || !e.title) throw new BadRequest("date and title are required");
  e.expected_benchmarks = badRequestOn(() => parseExpectedBenchmarks(e.expected_benchmarks));
  await setPlan(c.var.env.db, [e], false, { source: "app" });
  return c.json({ ok: true });
});

api.delete("/plan/:id", async (c) => {
  await c.var.env.db.prepare("DELETE FROM plan WHERE id = ?").bind(Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

// The climber's answer to a coach question (#52): { answer } or { skip: true }.
api.put("/coach/questions/:id", async (c) => {
  const today = todayIn((await getProfile(c.var.env.db)).timezone);
  return c.json(await answerQuestion(c.var.env.db, Number(c.req.param("id")), await c.req.json<any>(), today));
});

// Notes to the coach (#65): free text sent from Today; the next daily review reads them.
api.get("/coach/notes", async (c) => c.json(await listClimberNotes(c.var.env.db)));
api.post("/coach/notes", async (c) => c.json({ id: await addClimberNote(c.var.env.db, await c.req.json<any>(), clientId(c)) }));

// Coach activity for Settings (#64): last run, when the next one is expected, and past runs. `auto` says
// whether logged sessions start the review (worker/autoStart.ts) and when the next one is due.
api.get("/coach/runs", async (c) =>
  c.json({ ...(await coachActivity(c.var.env.db, Number(c.req.query("limit") ?? 30))), auto: await autoStartStatus(c.var.env) }),
);

// Connecting a Claude account (#148). The status is safe to cache on the phone; the URL contains MCP_TOKEN, so it
// has its own request that the app never stores.
const connectorStatus = async (env: UserEnv) => ({
  enabled: await coachEnabled(env.db),
  used: await connectorUsed(env.db),
  automatic: (await routinesAvailable(env)).review,
  triage: isAppOwner(env),
  urlShown: canShowConnectorUrl(env),
});
api.get("/coach/connector", async (c) => c.json(await connectorStatus(c.var.env)));
// The "Claude coach" switch in Profile & settings (worker/coachSwitch.ts). App token only: MCP can't change it.
api.put("/coach/enabled", async (c) => {
  const { enabled } = await c.req.json<any>();
  if (typeof enabled !== "boolean") throw new BadRequest("enabled must be true or false");
  await setCoachEnabled(c.var.env.db, enabled);
  return c.json(await connectorStatus(c.var.env));
});
// MCP_TOKEN is user 1's. Anyone else's connector token is only stored as a hash, so their URL can't be shown.
const canShowConnectorUrl = (env: UserEnv) => env.db.userId === OWNER_ID;
const NO_MEMBER_URL =
  "Your connector URL comes from the app's owner, with your setup link. In Claude, add it under Customize → Connectors → Add custom connector.";
api.get("/coach/connector/url", (c) => {
  c.header("Cache-Control", "no-store");
  if (!canShowConnectorUrl(c.var.env)) return c.json({ url: null, problem: NO_MEMBER_URL });
  return c.json({ url: connectorUrl(new URL(c.req.url).origin, c.env.MCP_TOKEN) });
});

// Start the coach review or the issue worker now, from Coach → Coach activity (needs the routine's
// API trigger secrets; see worker/routines.ts). The same triggers start them after a logged session.
api.get("/coach/routines", async (c) =>
  c.json((await coachEnabled(c.var.env.db)) ? await routinesAvailable(c.var.env) : { review: false, worker: false }),
);
api.post("/coach/routines/:name/run", async (c) => {
  const name = c.req.param("name");
  if (!isRoutineName(name)) throw new NotFound(`No routine "${name}"`);
  return c.json(await startFromApp(c.var.env, name));
});

// Automatic reviews set up from the app (worker/routineSecrets.ts): the routine's trigger URL and token are
// saved in this copy's database. The token is never returned. "source" says where the trigger comes from:
// worker secrets (the owner's deployment) or the form.
const routineSetup = async (env: UserEnv) => ({ source: await reviewSource(env), triage: isAppOwner(env) });
api.get("/coach/routine-setup", async (c) => c.json(await routineSetup(c.var.env)));
api.put("/coach/routine-setup", async (c) => {
  await saveTrigger(c.var.env.db, await c.req.json());
  return c.json(await routineSetup(c.var.env));
});
api.delete("/coach/routine-setup", async (c) => {
  await removeTrigger(c.var.env.db);
  return c.json(await routineSetup(c.var.env));
});
// The test button starts one review, the same as Run now.
api.post("/coach/routine-setup/test", async (c) => c.json(await startFromApp(c.var.env, "review")));

// Climbing days picked with Today's "Plan my climbing days" button (#56): { days: [dates], note }.
api.put("/coach/climbing-days", async (c) => {
  if (!(await coachEnabled(c.var.env.db))) throw new BadRequest(COACH_OFF_MESSAGE); // it creates a coach question
  const today = todayIn((await getProfile(c.var.env.db)).timezone);
  return c.json(await setClimbingDays(c.var.env.db, await c.req.json<any>(), today));
});

// App feedback (#52): typed in the app, triaged into GitHub issues by the daily coach review. It all lives in the
// owner's rows. Anyone else's waits there for approval: a member's (#210) is written through the owner's handle,
// an added instance's goes through the FEEDBACK binding (#146). null = the request is the owner's own.
const othersFeedback = (env: UserEnv) => {
  if (isAppOwner(env)) return null;
  return env.INSTANCE_ID ? feedbackService(env) : memberFeedback(ownerDb(env), env.db.userId);
};
api.get("/feedback", async (c) => {
  const others = othersFeedback(c.var.env);
  if (!others) return c.json(await withIssueStatus(c.env, ownerRows(await listFeedback(c.var.env.db))));
  const rows = unwrap(await others.list());
  // The binding has added the issues' progress already (worker/feedbackBridge.ts).
  return c.json(c.env.INSTANCE_ID ? rows : await withIssueStatus(c.env, rows));
});
// Items from other people waiting for the owner's approval (#147); always 0 for anyone else.
api.get("/feedback/waiting", async (c) => c.json({ count: isAppOwner(c.var.env) ? await countWaitingFeedback(c.var.env.db) : 0 }));
// The owner's decision on someone else's item: { decision: "approve" | "reject" | "priority", priority? }.
api.post("/feedback/:id/review", async (c) => {
  if (!isAppOwner(c.var.env)) throw new Forbidden("Only the app's owner can approve feedback");
  await reviewFeedback(c.var.env.db, Number(c.req.param("id")), await c.req.json<any>());
  return c.json({ ok: true });
});
api.post("/feedback", async (c) => {
  const body = await c.req.json<any>();
  const others = othersFeedback(c.var.env);
  if (!others) return c.json({ id: await addFeedback(c.var.env.db, body, clientId(c)) });
  return c.json(unwrap(await others.add(body, clientId(c))));
});
api.put("/feedback/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const body = await c.req.json<any>();
  const others = othersFeedback(c.var.env);
  if (others) unwrap(await others.edit(id, body));
  else await editFeedback(c.var.env.db, id, body);
  return c.json({ ok: true });
});
api.delete("/feedback/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const others = othersFeedback(c.var.env);
  if (others) unwrap(await others.remove(id));
  else await deleteFeedback(c.var.env.db, id);
  return c.json({ ok: true });
});

api.get("/benchmarks", async (c) => {
  const { results } = await c.var.env.db.prepare("SELECT * FROM benchmarks ORDER BY date DESC, id DESC").all();
  return c.json(results);
});

api.post("/benchmarks", async (c) => {
  const b = await c.req.json<any>();
  if (!isDate(b.date) || !b.name || b.value === undefined) throw new BadRequest("date, name and value are required");
  await c.var.env.db.prepare("INSERT INTO benchmarks (date, name, value, unit, notes) VALUES (?, ?, ?, ?, ?)")
    .bind(b.date, b.name, String(b.value), b.unit ?? null, b.notes ?? null)
    .run();
  return c.json({ ok: true });
});

api.delete("/benchmarks/:id", async (c) => {
  await c.var.env.db.prepare("DELETE FROM benchmarks WHERE id = ?").bind(Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

// Which build and which copy the app is talking to (#186), shown under Profile & settings. The same for every user
// of a deployment: the deployed commit's time (#70) and, on an added instance only, its opaque id (#145).
api.get("/about", (c) => c.json({ deployed_epoch: deployedEpoch(c.env), instance: c.env.INSTANCE_ID || null }));

// The app's welcome steps show only while this is true (worker/setup.ts).
api.get("/setup", async (c) => c.json({ fresh: await isFresh(c.var.env.db) }));

api.get("/profile", async (c) => c.json(await getProfile(c.var.env.db)));

api.put("/profile", async (c) => {
  await updateProfile(c.var.env.db, await c.req.json<any>());
  return c.json(await getProfile(c.var.env.db));
});

// Backup: every user table as JSON, or ?format=csv&table=<name> for one table.
api.get("/export", async (c) => {
  const db = c.var.env.db;
  const format = c.req.query("format") ?? "json";
  if (format !== "json" && format !== "csv") throw new BadRequest("format must be json or csv");
  // Only tables with per-user rows: the handle reaches nothing else.
  const tables = userTables([...SCOPED_TABLES]);
  const date = todayIn((await getProfile(db)).timezone);
  // A member's feedback is kept in the owner's rows (#187), so their own table does not hold it.
  const isMember = !isAppOwner(c.var.env) && !c.env.INSTANCE_ID;
  const ownRows = async (table: string, rows: Record<string, unknown>[]) =>
    isMember && table === "app_feedback" ? [...rows, ...(await memberFeedbackRows(ownerDb(c.var.env), db.userId))] : rows;

  if (format === "csv") {
    const table = c.req.query("table");
    if (!table || !tables.includes(table)) throw new BadRequest(`table must be one of: ${tables.join(", ")}`);
    const columns = await tableColumns(c.env, table);
    const { results } = await db.prepare(`SELECT * FROM ${table} ORDER BY ${exportOrder(table)}`).all();
    return c.body(toCsv(columns, await ownRows(table, results)), 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFilename(date, "csv", table)}"`,
      "Cache-Control": "no-store",
    });
  }

  const rows = tables.length ? await db.batch(tables.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY ${exportOrder(t)}`))) : [];
  const schemaVersion = await lastMigration(c.env);
  const file = buildExport(
    Object.fromEntries(await Promise.all(tables.map(async (t, i) => [t, await ownRows(t, rows[i].results as Record<string, unknown>[])]))),
    schemaVersion,
    new Date(),
  );
  return c.body(JSON.stringify(file, null, 2), 200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="${exportFilename(date)}"`,
    "Cache-Control": "no-store",
  });
});

app.route("/api", api);

export { FeedbackBridge } from "./feedbackBridge";
export { QueryCopy } from "./queryCopy";
export default app;
