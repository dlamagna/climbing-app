// Documentation for every table and column, returned by the MCP get_schema tool.
//
// D1 strips SQL comments when it applies migrations, so sqlite_master only holds bare CREATE statements.
// The docs live here instead and are inlined into get_schema's output as `-- comment` lines.
//
// Every new migration that adds a table or column MUST add matching COLUMN_DOCS entries (and remove
// entries for anything it drops). worker/schema-docs.test.ts applies all migrations to an in-memory
// SQLite and fails on undocumented columns and on stale entries.
//
// Conventions: dates are local calendar dates as 'YYYY-MM-DD'; timestamps are UTC ISO strings
// ('YYYY-MM-DDTHH:MM:SSZ').

export const SCHEMA_NOTES =
  "Column docs come from code (worker/schema-docs.ts) because D1 strips SQL comments. " +
  "Dates are local calendar dates 'YYYY-MM-DD'; timestamps (created_at, updated_at) are UTC ISO strings. " +
  "Training load = duration_min * rpe.";

const CREATED_AT = "when the row was inserted (UTC timestamp)";
const CLIENT_ID =
  "random id sent by the phone for idempotent offline replays; NULL for older rows and rows written via MCP";

export const TABLE_DOCS: Record<string, string> = {
  users: "the people sharing this database (shared-database epic, #191); user 1 is the owner (is_owner = 1), everyone else a member; user 1 holds all pre-existing rows",
  checkins: "one morning check-in per day; values are rough, entered with a few taps",
  sessions: "completed training sessions",
  hang_logs: "written automatically by the hangboard timer, one row per timer run",
  timer_presets: "hangboard timer presets shown in the app",
  injuries: "injuries; active while resolved_on is NULL",
  injury_updates: "daily follow-up for an injury, recorded from the morning check-in",
  plan: "planned sessions, usually written by Claude via MCP set_plan",
  coach_notes: "recommendations Claude writes back; shown on the app's Coach tab",
  coach_runs: "one row per daily coach review run (MCP record_coach_run); the next run reviews data written after seen_through",
  app_feedback: "feedback about the app typed in the app; status and reply say what was done with it",
  connector_use: "one row once a Claude connector has made its first tool call; the app's Coach tab shows setup steps until then",
  climber_notes: "free-text notes the climber sends the coach from the app's Coach tab; the daily review gets the ones written since its last run",
  routine_starts: "starts of the coach review and issue worker routines: automatic ones when a session is logged, and Run now from the app's Coach tab",
  coach_questions: "questions Claude asks the climber (MCP ask_question); shown on the app's Coach tab until answered, skipped, expired or closed",
  benchmarks: "benchmark / test results over time",
  gym_colors: "the colour of each gym and outdoor location in the app's History chart, given the first time the chart shows it",
  profile: "free-form facts about the climber as key/value pairs: goal, trip_date, level, availability, timezone... Not injuries: those are rows in injuries. The coach_enabled row is the app's Claude coach switch, changed only in the app",
};

export const COLUMN_DOCS: Record<string, Record<string, string>> = {
  checkins: {
    date: "the morning of the check-in (one row per date)",
    sleep_hours: "hours slept last night",
    sleep_quality: "last night's sleep: 1 bad, 2 ok, 3 good",
    feeling: "1 wrecked .. 5 fresh (energy and soreness in one)",
    drinks: "alcoholic drinks the day before (5 = 5 or more)",
    protein: "protein intake the day before, rough: 'low' | 'ok' | 'high'",
    weight_kg: "body weight in kg, optional",
    note: "free text",
    updated_at: "last time the check-in was written (UTC timestamp)",
  },
  sessions: {
    id: "row id",
    date: "day of the session",
    type: "boulder | board | lead | toprope | hangboard | strength | endurance | cardio | mobility | other. Lead and top rope were one type (lead) before toprope was added, so older rope sessions are all lead",
    duration_min: "duration in minutes",
    rpe: "effort 1..10; training load = duration_min * rpe",
    max_grade: "hardest send, free text (e.g. '6C', 'V5', '7a'); get_overview adds it parsed and converted as grade (worker/grades.ts)",
    notes: "free text",
    created_at: CREATED_AT,
    client_id: CLIENT_ID,
    updated_at: "when the session was last edited after logging (UTC timestamp); NULL = never edited",
    plan_id:
      "references plan.id: pinned link to the planned entry this session was (e.g. done on another day); NULL = matched automatically by date and type at read time. Cleared when that plan entry is deleted or replaced by set_plan",
    tags: "optional style tags (boulder/board/lead/toprope only), comma-separated in this order: crimpy, open-hand, slab, vertical, overhang, board, technique, projecting, volume, endurance; NULL = untagged. Weights finger load together with the type (worker/tags.ts)",
    outdoor: "1 = climbed outdoors (crag, boulders), 0 = indoors (default; all sessions before this column existed). Only climbing types (boulder/board/lead/toprope) can be 1",
    gym: "where the session was done: a gym name for indoor sessions, a location (crag, boulders) for outdoor ones, free text (#48, #120); gyms and locations are suggested separately. The app offers previously used names and reuses the stored spelling when the same name is typed with different case or spacing. NULL = not given",
  },
  hang_logs: {
    id: "row id",
    date: "day of the hangboard session",
    preset: "timer preset name used, e.g. 'Max hangs'",
    on_s: "seconds hanging per rep",
    off_s: "seconds rest between reps",
    reps: "planned reps per set",
    sets: "planned sets",
    set_rest_s: "seconds rest between sets",
    completed_reps: "total hangs actually done across all sets (stopping early is recorded)",
    edge_mm: "edge depth in mm",
    grip: "e.g. 'half crimp', 'open hand'",
    added_kg: "added weight in kg; negative = assisted",
    notes: "free text",
    created_at: CREATED_AT,
    client_id: CLIENT_ID,
    warmup: "1 = a warm-up for that day's climbing (#50): part of that session, so no 'hangboard' session of its own and no load; 0 = training (default)",
  },
  timer_presets: {
    id: "row id",
    name: "preset name, e.g. 'Max hangs' (copied into hang_logs.preset)",
    prep_s: "seconds of countdown before the first rep",
    on_s: "seconds hanging per rep",
    off_s: "seconds rest between reps",
    reps: "reps per set",
    sets: "number of sets",
    set_rest_s: "seconds rest between sets",
    edge_mm: "edge depth in mm",
    grip: "e.g. 'half crimp', 'open hand'",
    added_kg: "added weight in kg; negative = assisted",
    notes: "how to do the protocol",
    sort: "display order in the app (ascending)",
  },
  injuries: {
    id: "row id",
    body_part: "e.g. 'finger - A2 pulley', 'elbow', 'shoulder'",
    side: "'left' | 'right' | 'both'",
    description: "free text",
    started_on: "date the injury started",
    resolved_on: "date it resolved; NULL while active",
    created_at: CREATED_AT,
    session_id: "references sessions.id: the session that triggered the injury when logged from the session log; NULL otherwise or if that session was deleted",
    client_id: CLIENT_ID,
  },
  injury_updates: {
    id: "row id",
    injury_id: "references injuries.id",
    date: "day of the update (one update per injury per day)",
    pain: "0 none .. 10 worst",
    note: "free text",
    created_at: CREATED_AT,
    trend: "vs the day before: 'better' | 'same' | 'worse' | 'gone'",
    stiffness: "morning stiffness: 1 yes, 0 no, NULL not asked",
    red_flags: "comma-separated list of 'swelling', 'numbness', 'night_pain'; NULL if none",
  },
  plan: {
    id: "row id",
    date: "planned day (several entries per date allowed)",
    title: "short title, e.g. 'Limit bouldering', 'Rest'",
    type: "same vocabulary as sessions.type, or 'rest'",
    intensity: "'rest' | 'easy' | 'moderate' | 'hard'",
    details: "the actual workout: warm-up, sets, grades, times",
    created_at: CREATED_AT,
    status_override:
      "status set by hand in the app: 'planned' | 'done' | 'partial' | 'skipped' | 'swapped'; NULL = automatic (derived from sessions at read time, see get_overview plan_adherence)",
    duration_min: "planned duration in minutes, optional; a matched session under 60% of it counts as 'partial'",
    expected_benchmarks:
      "tests planned that day as a JSON array of {\"name\", \"unit\"} (names match benchmarks.name); NULL if none",
    source:
      "who wrote the entry: 'coach' (MCP set_plan) or 'app' (added by hand); NULL = written before this was tracked (treated as coach)",
  },
  coach_notes: {
    id: "row id",
    date: "day the note is for",
    text: "the recommendation, short enough to scan on a phone",
    created_at: CREATED_AT,
  },
  coach_runs: {
    id: "row id",
    outcome: "'updated' (changed the plan, notes, profile or questions) | 'no_change'",
    summary: "one or two lines for the climber, shown on the Coach tab; NULL for runs with nothing new",
    changes: "JSON array of short strings: what the run changed; NULL if nothing",
    seen_through: "UTC timestamp: data written up to here was reviewed (the next run looks at rows created or updated after it)",
    created_at: CREATED_AT,
  },
  routine_starts: {
    id: "row id",
    routine: "'review' (coach review) | 'worker' (issue worker)",
    started_by: "'session' (automatically, after a training session was logged) | 'app' (Run now on the Coach tab)",
    session_id: "for 'session' starts: id of the newest session it followed up; NULL for 'app'",
    status: "'starting' | 'started' | 'failed' | 'skipped' (the issue worker had no open P0 or P1 issues)",
    error: "why a start failed or was skipped; NULL otherwise",
    session_url: "the Claude Code session that was started, when Claude returned one",
    created_at: CREATED_AT,
  },
  connector_use: {
    id: "always 1",
    first_used_at: "first tool call through the connector (UTC timestamp)",
  },
  app_feedback: {
    id: "row id",
    text: "the feedback as typed (private: never copied into the public repo)",
    status: "'new' | 'filed' (became issue_number) | 'duplicate' (already covered by issue_number) | 'declined' | 'waiting_approval' (sent from another instance, ignored by the review until the owner approves it) | 'approved' (owner approved it; the review handles it like a new item) | 'rejected' (owner rejected it; never reviewed or filed)",
    priority: "'P0' | 'P1' | 'P2' picked in the app (the review files the issue with it); NULL = not picked, the review decides",
    issue_number: "GitHub issue it was filed as or is a duplicate of; NULL otherwise",
    issue_url: "that issue's link",
    reply: "Claude's short note back, shown in the app",
    handled_at: "when Claude resolved it (UTC timestamp)",
    client_id: CLIENT_ID,
    created_at: CREATED_AT,
    source_instance:
      "NULL = the owner's own; else who sent it, set by the server: an added instance's id (e.g. u2), or 'user:N' for member N of the shared database, whose items are stored in the owner's rows (user_id 1) and belong in that member's export and deletion",
    source_name: "display name of that sender ('Member N' for user:N); NULL for the owner's own items",
  },
  gym_colors: {
    outdoor: "1 = an outdoor location, 0 = a gym",
    gym_key: "sessions.gym in comparison form: lower case, no accents, single spaces",
    slot: "palette position, 0 upwards in order of assignment; not a colour value",
    created_at: CREATED_AT,
    user_id: "whose row this is",
  },
  climber_notes: {
    id: "row id",
    text: "the note as typed: extra context for the coach",
    client_id: CLIENT_ID,
    created_at: CREATED_AT,
  },
  coach_questions: {
    id: "row id",
    question: "the question as shown in the app",
    why: "why it is asked, shown under the question; NULL if not given",
    options: "JSON array of answer chips; NULL = free-text question",
    allow_text: "1 = a typed answer is allowed besides the chips, 0 = chips only",
    expires_on: "last day it is shown (local date); NULL = until closed",
    answer: "the climber's answer (a chip label or typed text); NULL until answered",
    answered_at: "when it was answered (UTC timestamp)",
    skipped_at: "when the climber skipped it without answering (UTC timestamp)",
    closed_at: "when Claude closed it: answer used, or question withdrawn (UTC timestamp); closed questions are never shown again",
    run_id: "coach_runs.id of the last run before it was asked (NULL if none)",
    multi: "1 = several chips can be picked; the answer lists them comma-separated",
    topic: "unique key of a question the server creates itself: 'week_days:<Monday>' for the weekly 'which days will you climb' question (#54); NULL for questions Claude asks",
    created_at: CREATED_AT,
  },
  benchmarks: {
    id: "row id",
    date: "day of the test",
    name: "e.g. 'max hang 20mm 10s', 'max pull-ups', 'project grade'",
    value: "result as text (may be a number or a grade)",
    unit: "e.g. 'kg added', 'reps'",
    notes: "free text",
    created_at: CREATED_AT,
    session_id:
      "references sessions.id: set when the result was entered with a session on the Log page (one per name per session, date follows the session); NULL for results from the Benchmarks page or MCP, or if the session was deleted",
  },
  profile: {
    key: "fact name, e.g. 'goal', 'trip_date', 'level', 'weekly_availability', 'timezone'",
    value: "fact value as text",
    updated_at: "last time the value was set (UTC timestamp)",
  },
};

// Removes `-- ...` and `/* ... */` comments (outside string literals and quoted identifiers).
function stripComments(sql: string): string {
  let out = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      const end = sql.indexOf(close, i + 1);
      const stop = end === -1 ? sql.length : end + 1;
      out += sql.slice(i, stop);
      i = stop - 1;
    } else if (c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 1;
      out += " ";
    } else {
      out += c;
    }
  }
  return out;
}

// Splits on commas that are not inside parentheses or quotes.
function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const end = s.indexOf(c === "[" ? "]" : c, i + 1);
      i = end === -1 ? s.length : end;
    } else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

const TABLE_CONSTRAINT = /^(constraint|primary|unique|check|foreign)\b/i;

function unquote(name: string): string {
  return name.replace(/^["`[]|["`\]]$/g, "");
}

// Rewrites one CREATE TABLE statement with one column per line and its doc as a trailing comment.
// Returns the statement unchanged if it doesn't look like a plain CREATE TABLE (...).
export function annotateCreateTable(sql: string): string {
  const clean = stripComments(sql).trim();
  const head = clean.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("[^"]+"|`[^`]+`|\[[^\]]+\]|[\w.]+)\s*\(/i);
  const close = clean.lastIndexOf(")");
  if (!head || close < head[0].length) return sql;
  const table = unquote(head[1].replace(/^main\./i, ""));
  const docs = COLUMN_DOCS[table] ?? {};
  const defs = splitTopLevel(clean.slice(head[0].length, close))
    .map((d) => d.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const lines = defs.map((def, i) => {
    const comma = i < defs.length - 1 ? "," : "";
    const col = TABLE_CONSTRAINT.test(def) ? undefined : unquote(def.split(" ")[0]);
    const doc = col !== undefined ? docs[col] : undefined;
    return `  ${def}${comma}${doc ? ` -- ${doc}` : ""}`;
  });
  const tableDoc = TABLE_DOCS[table];
  const suffix = clean.slice(close + 1).trim();
  return `${tableDoc ? `-- ${table}: ${tableDoc}\n` : ""}${head[0].trim()}\n${lines.join("\n")}\n)${suffix ? ` ${suffix}` : ""}`;
}

// get_schema output: every statement from sqlite_master, CREATE TABLEs annotated with COLUMN_DOCS.
export function annotateSchema(statements: string[]): string {
  const body = statements.map((s) => (/^\s*CREATE\s+TABLE\b/i.test(s) ? annotateCreateTable(s) : s.trim()));
  return `-- ${SCHEMA_NOTES}\n\n${body.join(";\n\n")};`;
}

// Shared database (#180): these tables got a user_id column, and users is new.
const USER_ID = "whose row it is, set by the server on every write. The app owner's rows are 1; query also returns other users' rows, so keep to user_id = 1";
for (const t of [
  "sessions", "hang_logs", "timer_presets", "injuries", "injury_updates", "plan", "coach_notes", "benchmarks",
  "climber_notes", "coach_runs", "coach_questions", "app_feedback", "connector_use", "routine_starts",
  "checkins", "profile", // user_id added by the natural key rebuild (#181)
]) COLUMN_DOCS[t].user_id = USER_ID;
COLUMN_DOCS.users = {
  id: "user id (1 = the owner)",
  created_at: CREATED_AT,
  token_hash: "SHA-256 of the user's app token; NULL = none (the owner can use the APP_TOKEN secret) (#185); 'deleted' = the user was deleted and the row only keeps their id from being reused (#187)",
  mcp_token_hash: "SHA-256 of the user's connector token; NULL = none (the owner can use the MCP_TOKEN secret) (#185)",
  active: "1 = can sign in, 0 = deactivated (their tokens are refused)",
  is_owner: "1 = the owner (user 1 only): owner-only features are theirs; 0 = a member (#210)",
};
