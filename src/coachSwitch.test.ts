// The "Claude coach" switch in the app, pages rendered without a browser. Made-up data only.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { setCoachSwitch } from "./coachSwitch";
import Coach from "./pages/Coach";
import Feedback from "./pages/Feedback";
import More from "./pages/More";
import Plan from "./pages/Plan";
import Settings from "./pages/Settings";
import Today from "./pages/Today";
import { activeTabFor, tabsFor } from "./tabs";

const load = { total: 0, finger: 0, finger_raw: 0 };
const responses: Record<string, unknown> = {
  "/coach/connector": { enabled: true, used: false, automatic: false, triage: true },
  "/today": {
    checkin: null,
    last_checkin: null,
    plan: [],
    coach_notes: [],
    sessions: [],
    injuries: [],
    load: { last7: load, prev28_weekly_avg: load, history_days: 0, baseline_status: "building", ratio_total: null, ratio_finger: null },
    coach_questions: [{ id: 1, question: "Any trips?", options: [], allow_text: 1 }],
  },
  "/plan": [],
  "/profile": {},
  "/feedback": [],
};

vi.mock("./api", () => ({
  useApi: (path: string) => ({ data: responses[path.split("?")[0]] ?? null, error: null, reload: () => undefined, setData: () => undefined }),
  get: async () => null,
  getToken: () => null,
}));
// Their own content isn't under test, and they read browser APIs.
vi.mock("./setup", () => ({ isStandalone: () => true }));
vi.mock("./theme", () => ({ THEMES: [], getTheme: () => "dark" }));
vi.mock("./components/WeekSummary", () => ({ WeekSummary: () => null }));

// Settings reads the theme's background colour.
vi.stubGlobal("document", { documentElement: {} });
vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));

const render = (page: () => unknown) => renderToStaticMarkup(createElement(page as () => null));
const COACH_WORDS = /coach|claude/i;

describe("coach switch off", () => {
  it.each([
    ["Today", Today],
    ["More", More],
    ["Plan", Plan],
    ["Feedback", Feedback],
  ])("%s has no coach wording", (_name, page) => {
    setCoachSwitch(false);
    expect(render(page)).not.toMatch(COACH_WORDS);
  });

  it("Settings has the switch and nothing else about the coach", () => {
    setCoachSwitch(false);
    const page = render(Settings);
    expect(page).toContain("Claude coach");
    expect(page).not.toContain("Add a coach");
    expect(page).not.toContain("Claude reads this");
  });

  it("a direct #/coach link says it is off and points to the switch", () => {
    setCoachSwitch(false);
    const page = render(Coach);
    expect(page).toContain("Claude coach is turned off.");
    expect(page).toContain('href="#/settings"');
    expect(page).not.toContain("Add a coach");
  });

  it("nothing of the coach page shows while the switch isn't known", () => {
    setCoachSwitch(undefined);
    expect(render(Coach)).not.toMatch(/Coach asks|Notes to the coach|First review/);
  });

  it("there is no Coach tab, wherever it was", () => {
    for (const inMore of [true, false]) expect(tabsFor(inMore, false).map((t) => t.route)).not.toContain("coach");
    expect(activeTabFor("coach", true, [])).toBe("more");
  });
});

describe("coach switch on", () => {
  it("shows the coach as before, with the setup steps until a connector is used", () => {
    setCoachSwitch(true);
    expect(render(More)).toContain('href="#/coach"');
    expect(render(Today)).toContain("The coach has a question");
    expect(render(Plan)).toContain("ask Claude");
    expect(render(Settings)).toContain("First review");
    expect(render(Coach)).toContain("First review");
    expect(tabsFor(false, true).map((t) => t.route)).toContain("coach");
  });
});
