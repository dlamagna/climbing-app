// get_report (#184): fixed, parameterised reports over the requesting user's own rows. Members have this instead of
// the free-form query tool, which reads every user's rows and is the owner's only. Every statement runs through
// the scoped handle, and names its columns so user_id is not returned.

import { BadRequest } from "./errors";
import { isIsoDate } from "./injury-dates";
import { type Tool, dateSchema } from "./mcp-common";

export const REPORT_ROW_CAP = 500;

interface Range {
  from: string;
  to: string;
  name: string | null;
}

interface Report {
  sql: string;
  params: (r: Range) => unknown[];
}

const between = (r: Range) => [r.from, r.to];

export const REPORTS: Record<string, Report> = {
  sessions: {
    sql: "SELECT id, date, type, duration_min, rpe, duration_min * rpe AS load, max_grade, tags, outdoor, gym, notes FROM sessions WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT 501",
    params: between,
  },
  checkins: {
    sql: "SELECT date, sleep_hours, sleep_quality, feeling, drinks, protein, weight_kg, note FROM checkins WHERE date BETWEEN ? AND ? ORDER BY date DESC LIMIT 501",
    params: between,
  },
  hangs: {
    sql: "SELECT id, date, preset, grip, edge_mm, added_kg, completed_reps, warmup, notes FROM hang_logs WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT 501",
    params: between,
  },
  // Injuries that were active at any point in the range.
  injuries: {
    sql: "SELECT id, body_part, side, description, started_on, resolved_on FROM injuries WHERE started_on <= ? AND (resolved_on IS NULL OR resolved_on >= ?) ORDER BY started_on DESC, id DESC LIMIT 501",
    params: (r) => [r.to, r.from],
  },
  injury_updates: {
    sql: "SELECT injury_id, date, pain, trend, stiffness, red_flags, note FROM injury_updates WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT 501",
    params: between,
  },
  benchmarks: {
    sql: "SELECT date, name, value, unit, notes FROM benchmarks WHERE date BETWEEN ? AND ? AND (? IS NULL OR name = ?) ORDER BY date DESC, id DESC LIMIT 501",
    params: (r) => [r.from, r.to, r.name, r.name],
  },
  plan: {
    sql: "SELECT id, date, title, type, intensity, details, duration_min, source, status_override FROM plan WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT 501",
    params: between,
  },
  coach_notes: {
    sql: "SELECT date, text FROM coach_notes WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC LIMIT 501",
    params: between,
  },
  daily_load: {
    sql: "SELECT date, COUNT(*) AS sessions, SUM(duration_min) AS minutes, SUM(duration_min * rpe) AS load FROM sessions WHERE date BETWEEN ? AND ? GROUP BY date ORDER BY date DESC LIMIT 501",
    params: between,
  },
  load_by_type: {
    sql: "SELECT type, COUNT(*) AS sessions, SUM(duration_min) AS minutes, SUM(duration_min * rpe) AS load FROM sessions WHERE date BETWEEN ? AND ? GROUP BY type ORDER BY load DESC LIMIT 501",
    params: between,
  },
};

function date(v: unknown, name: string, fallback: string): string {
  if (v === undefined || v === null || v === "") return fallback;
  if (!isIsoDate(v)) throw new BadRequest(`${name} must be YYYY-MM-DD`);
  return v;
}

export const REPORT_TOOL: Tool = {
  name: "get_report",
  description: `A fixed report over the climber's own data, newest first, capped at ${REPORT_ROW_CAP} rows. Reports: sessions, checkins, hangs (hangboard timer runs), injuries (active at any point in the range), injury_updates, benchmarks, plan, coach_notes, daily_load and load_by_type (load = duration_min * rpe). Leave from / to out for everything.`,
  inputSchema: {
    type: "object",
    properties: {
      report: { type: "string", enum: Object.keys(REPORTS) },
      from: dateSchema,
      to: dateSchema,
      name: { type: "string", description: "benchmarks only: one benchmark's exact name" },
    },
    required: ["report"],
  },
  annotations: { readOnlyHint: true },
  run: async (a, env) => {
    if (typeof a.report !== "string" || !Object.hasOwn(REPORTS, a.report)) {
      throw new BadRequest(`report must be one of ${Object.keys(REPORTS).join(", ")}`);
    }
    if (a.name !== undefined && typeof a.name !== "string") throw new BadRequest("name must be text");
    const report = REPORTS[a.report];
    const range = { from: date(a.from, "from", "0000-01-01"), to: date(a.to, "to", "9999-12-31"), name: a.name ?? null };
    const { results } = await env.db.prepare(report.sql).bind(...report.params(range)).all();
    return results.length > REPORT_ROW_CAP ? { truncated: true, rows: results.slice(0, REPORT_ROW_CAP) } : results;
  },
};
