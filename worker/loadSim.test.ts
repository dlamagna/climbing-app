// The Load page's numbers (#173). Made-up data only.
import { beforeAll, describe, expect, it } from "vitest";
import { addDays, computeLoadStats } from "./load";
import { type LoadInputs, currentLoad, loadWeeks, rampLevel, simulate } from "./loadSim";
import { readiness } from "./readiness";
import { polyfillTimingSafeEqual, testApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const TODAY = "2031-03-12";

// One 60 min effort-5 boulder session (load 300) every other day for `days` days, ending yesterday.
const inputs = (days = 42): LoadInputs => ({
  today: TODAY,
  rows: Array.from({ length: days / 2 }, (_, i) => ({ date: addDays(TODAY, -1 - 2 * i), type: "boulder", load: 300 })),
  first_session_date: days ? addDays(TODAY, -(days - 1)) : null,
  checkins: [],
});

const session = (duration_min: number, rpe = 5, type = "boulder") => ({ type, duration_min, rpe });

describe("#173 load simulator", () => {
  it("#173 adds a hypothetical session to today's load exactly as logging it would", () => {
    const d = inputs();
    const before = structuredClone(d);
    const sim = simulate(d, [session(120, 8)], "session");
    const logged = computeLoadStats([...d.rows, { date: TODAY, type: "boulder", load: 960 }], TODAY, d.first_session_date, 8);
    expect(sim).toEqual(logged);
    expect(sim.last7.total).toBe(currentLoad(d).last7.total + 960);
    expect(d).toEqual(before); // nothing is kept
  });

  it("#173 compares a hypothetical week with the 4 weeks ending today", () => {
    const d = inputs();
    const sim = simulate(d, [session(60), session(60), session(60)], "week");
    expect(sim.last7.total).toBe(900); // only the hypothetical week
    expect(sim.prev_week?.total).toBe(currentLoad(d).last7.total);
    expect(sim.prev28_weekly_avg.total).toBe(1050); // 14 logged sessions of 300 in the last 28 days
    expect(sim.ratio_total).toBe(0.86);
    expect(rampLevel(sim)).toBe("none");
  });

  it("#173 calls a ramp with the readiness thresholds, on total or finger load", () => {
    const d = inputs();
    const week = (min: number, type = "boulder") => simulate(d, [session(min, 5, type)], "week");
    expect(rampLevel(week(270))).toBe("none"); // 1350 / 1050 = 1.29
    expect(rampLevel(week(290))).toBe("fast"); // 1.38
    expect(rampLevel(week(340))).toBe("hard"); // 1.62
    // Board weighs more on the fingers: total is under the cut-off, fingers are not.
    const board = week(260, "board");
    expect(board.ratio_total).toBe(1.24);
    expect(rampLevel(board)).toBe("fast");
    expect(rampLevel(week(340, "cardio"))).toBe("hard");
    for (const min of [270, 290, 340]) {
      const load = week(min);
      const coach = readiness({ feeling: 5 }, load, [], { today: TODAY });
      expect(coach.level === "green").toBe(rampLevel(load) === "none");
    }
  });

  it("#173 gives no verdict while the baseline is building, and a milder one while provisional", () => {
    expect(rampLevel(simulate(inputs(0), [session(600, 10)], "session"))).toBe("unknown");
    expect(rampLevel(simulate(inputs(0), [session(600, 10)], "week"))).toBe("unknown");
    expect(rampLevel(simulate(inputs(8), [session(600, 10)], "session"))).toBe("unknown");
    expect(rampLevel(simulate(inputs(20), [session(600, 10)], "session"))).toBe("fast");
  });

  it("#173 judges a week against the history there really is, not the 7 days it adds", () => {
    const week = (days: number) => simulate(inputs(days), [session(600, 10)], "week");
    for (const days of [0, 8, 20, 21]) {
      const current = currentLoad(inputs(days));
      expect(week(days), `${days} days`).toMatchObject({
        history_days: current.history_days,
        baseline_status: current.baseline_status,
        ratio_provisional: current.ratio_provisional,
      });
    }
    for (const days of [0, 8]) {
      expect(week(days), `${days} days`).toMatchObject({ ratio_total: null, ratio_finger: null, pct_vs_avg: { total: null, finger: null } });
      expect(rampLevel(week(days))).toBe("unknown");
    }
    // Provisional history: a ramp is at most "fast".
    for (const days of [20, 21]) expect(rampLevel(week(days)), `${days} days`).toBe("fast");
    // The previous week is the last 7 real days: nothing to compare with until there are 7.
    expect(week(6).pct_vs_prev_week).toEqual({ total: null, finger: null });
    expect(week(8).pct_vs_prev_week.total).not.toBeNull();
  });

  it("#173 puts sleep and drinks next to each week's load, leaving unrecorded weeks empty", () => {
    const d = inputs();
    d.checkins = [
      { date: "2031-03-10", sleep_hours: 6, drinks: 5 },
      { date: "2031-03-11", sleep_hours: 7.5, drinks: 1 },
      { date: "2031-03-12", sleep_hours: null, drinks: null },
      { date: "2031-03-09", sleep_hours: 8, drinks: 0 },
    ];
    const weeks = loadWeeks(currentLoad(d).weeks, d.checkins);
    expect(weeks).toHaveLength(8);
    expect(weeks.at(-1)).toMatchObject({ week_start: "2031-03-10", sleep_hours: 6.8, nights: 2, drinks: 6, drinks_capped: true });
    expect(weeks.at(-2)).toMatchObject({ sleep_hours: 8, drinks: 0, drinks_capped: false });
    expect(weeks[0]).toMatchObject({ sleep_hours: null, nights: 0, drinks: null });
  });
});

describe("#173 GET /api/load", () => {
  it("#173 gives the same load numbers as Today and the coach, and writes nothing", async () => {
    const t = testApp();
    for (let i = 0; i < 20; i++) {
      const r = await t.send("POST", "/api/sessions", {
        body: { date: addDays(TODAY, -2 * i), type: i % 3 ? "boulder" : "lead", duration_min: i < 4 ? 120 : 60, rpe: 6 },
      });
      expect(r.status).toBe(200);
    }
    await t.send("PUT", `/api/checkins/${TODAY}`, { body: { sleep_hours: 7, drinks: 2 } });
    const count = () => ["sessions", "checkins", "routine_starts"].map((name) => t.count(name));
    const before = count();

    const res = await t.send("GET", `/api/load?date=${TODAY}`);
    expect(res.status).toBe(200);
    expect(res.body.checkins).toEqual([{ date: TODAY, sleep_hours: 7, sleep_quality: null, drinks: 2 }]);
    const page = currentLoad(res.body);
    const today = (await t.send("GET", `/api/today?date=${TODAY}`)).body.load;
    const { weeks: pageWeeks, ...numbers } = page;
    const { weeks: todayWeeks, ...theirs } = today;
    expect(numbers).toEqual(theirs);
    expect(pageWeeks.slice(-todayWeeks.length)).toEqual(todayWeeks);
    expect(count()).toEqual(before);
  });

  it("#173 refuses a request without a date", async () => {
    const t = testApp();
    expect((await t.send("GET", "/api/load")).status).toBe(400);
    expect((await t.send("GET", "/api/load?date=soon")).status).toBe(400);
  });
});
