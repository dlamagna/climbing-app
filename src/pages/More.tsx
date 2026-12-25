import { useApi } from "../api";
import { useCoachEnabled } from "../coachSwitch";
import { PageHeader } from "../components/ui";
import type { ConnectorStatus } from "../connector";
import { feedbackCopy, feedbackKind } from "../feedbackCopy";
import { coachInMore } from "../prefs";
import { hardRefreshBrowser } from "../hardRefresh";

const COACH_LINK = { href: "#/coach", title: "Coach", sub: "Notes, questions and reviews from Claude" };

const links = (coach: boolean) => [
  { href: "#/plan", title: "Plan", sub: coach ? "Upcoming sessions (Claude can write these)" : "Upcoming sessions" },
  { href: "#/load", title: "Load", sub: "Training load next to sleep and drinks, and what-if sessions" },
  { href: "#/injuries", title: "Injuries", sub: "Report one - adds a daily pain check until it's healed" },
  { href: "#/benchmarks", title: "Benchmarks", sub: "Test results and bodyweight over time" },
  { href: "#/grades", title: "Grade table", sub: "Font and V for boulders, French and YDS for routes" },
  { href: "#/settings", title: "Profile & settings", sub: coach ? "Goal, trip, availability, connecting Claude, export" : "Goal, trip, availability, export" },
  { href: "#/feedback", title: "App feedback", sub: "" }, // depends on the instance, see below
];

export default function More() {
  const coach = useCoachEnabled() === true;
  const triage = useApi<ConnectorStatus>("/coach/connector").data?.triage;
  const waiting = useApi<{ count: number }>("/feedback/waiting").data?.count ?? 0;
  const feedbackSub = feedbackCopy(feedbackKind(coach, triage)).menu;
  return (
    <div className="page">
      <PageHeader title="More" />
      <nav className="menu">
        {(coach && coachInMore() ? [COACH_LINK, ...links(coach)] : links(coach)).map((l) => (
          <a key={l.href} href={l.href}>
            <strong>
              {l.title}
              {l.href === "#/feedback" && waiting > 0 && <span className="tag status" aria-label={`${waiting} waiting for approval`}> {waiting}</span>}
            </strong>
            <span className="muted small">{l.href === "#/feedback" ? feedbackSub : l.sub}</span>
          </a>
        ))}
        <button type="button" className="menu-btn" onClick={() => void hardRefreshBrowser()}>
          <strong>Hard refresh</strong>
          <span className="muted small">Clear the cached app and load the latest version</span>
        </button>
      </nav>
    </div>
  );
}
