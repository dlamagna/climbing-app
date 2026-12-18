// What the Feedback, More and Settings pages say (#148), rendered without a browser. Made-up data only.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AddCoach } from "./components/addCoach";
import { setCoachSwitch } from "./coachSwitch";
import type { ConnectorStatus } from "./connector";
import Feedback from "./pages/Feedback";
import More from "./pages/More";

let status: ConnectorStatus | null;
vi.mock("./api", () => ({
  useApi: (path: string) => ({
    data: path === "/coach/connector" ? status : [{ id: 1, text: "Louder timer beeps", status: "new", priority: null, issue_number: null, created_at: "2026-01-05T10:00:00Z", reply: null }],
    error: null,
    reload: () => undefined,
  }),
}));

const render = (page: () => unknown) => renderToStaticMarkup(createElement(page as () => null));
const connected = (over: Partial<ConnectorStatus> = {}): ConnectorStatus => ({ enabled: true, used: true, automatic: false, triage: true, ...over });

beforeEach(() => {
  status = connected();
  setCoachSwitch(true);
});

describe("#148 feedback wording", () => {
  it("#148 the owner's deployment still says feedback becomes GitHub issues", () => {
    expect(render(More)).toContain("Bugs and ideas - the coach turns them into GitHub issues");
    const page = render(Feedback);
    expect(page).toContain("The daily review decides whether it becomes an issue on the app&#x27;s public GitHub repo.");
    expect(page).toContain("waiting for review");
    expect(page).toContain("What you send is visible to the other users of the app.");
    expect(page).toContain("Not picked: the coach decides.");
  });

  it.each([
    ["an added instance", connected({ triage: false })],
    ["a copy that hasn't answered yet", null],
  ])("#148 %s promises no triage", (_name, answer) => {
    status = answer;
    expect(render(More)).not.toMatch(/GitHub|coach turns/);
    const page = render(Feedback);
    expect(page).toContain("nothing reviews it automatically");
    expect(page).toContain("visible to the other users of the app");
    expect(page).not.toMatch(/daily review|waiting for review|coach decides|public GitHub/);
  });
});

describe("#148 the Add a coach card", () => {
  it("#148 shows the setup steps until a connector is used", () => {
    status = connected({ used: false });
    expect(render(AddCoach)).toContain("First review");
  });

  it("#148 shows only the buttons once connected", () => {
    const card = render(AddCoach);
    expect(card).toContain("Connected");
    expect(card).not.toContain("First review");
    expect(card).not.toContain("<ol");
  });
});
