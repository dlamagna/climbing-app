import { type ComponentType, useEffect, useState } from "react";
import { type ToastMessage, checkToken, flushOutbox, get, getToken, pendingCount, send, sendNow, setToken, toast } from "./api";
import { SetupLink } from "./components/SetupLink";
import { Welcome } from "./components/onboarding";
import Benchmarks from "./pages/Benchmarks";
import CheckinEdit from "./pages/CheckinEdit";
import Coach from "./pages/Coach";
import Feedback from "./pages/Feedback";
import GradeProgress from "./pages/GradeProgress";
import Grades from "./pages/Grades";
import History from "./pages/History";
import Injuries from "./pages/Injuries";
import Load from "./pages/Load";
import Log from "./pages/Log";
import More from "./pages/More";
import Plan from "./pages/Plan";
import Settings from "./pages/Settings";
import Timer from "./pages/Timer";
import Today from "./pages/Today";
import { refreshCoachSwitch, useCoachEnabled } from "./coachSwitch";
import { localToday } from "./dates";
import { coachInMore, setWelcomedOn } from "./prefs";
import {
  clearSetupToken,
  isStandalone,
  markSetupDone,
  otherLinkHost,
  pendingSetupToken,
  setupDone,
  tokenFromInput,
  welcomeDue,
} from "./setup";
import { activeTabFor, tabsFor } from "./tabs";
import { saveScroll, savedScroll } from "./viewState";

const ROUTES: Record<string, ComponentType> = {
  today: Today,
  log: Log,
  checkin: CheckinEdit,
  timer: Timer,
  coach: Coach,
  history: History,
  more: More,
  plan: Plan,
  injuries: Injuries,
  load: Load,
  benchmarks: Benchmarks,
  settings: Settings,
  feedback: Feedback,
  grades: Grades,
  "grade-progress": GradeProgress,
};

const MORE_ROUTES = ["more", "plan", "load", "injuries", "benchmarks", "settings", "feedback", "grades", "grade-progress"];

const currentPath = () => location.hash.replace(/^#\/?/, "");

// Returns the full path including query, so e.g. #/log?edit=5 -> #/log remounts the page.
function usePath() {
  const [path, setPath] = useState(currentPath);
  useEffect(() => {
    let current = currentPath();
    let raf = 0;
    // Pages load their data after mounting, so the page may not be tall enough yet; retry for a moment.
    const restore = (y: number, tries = 30) => {
      window.scrollTo(0, y);
      if (y > 0 && Math.abs(window.scrollY - y) > 1 && tries > 0) raf = requestAnimationFrame(() => restore(y, tries - 1));
    };
    const onChange = () => {
      saveScroll(current, window.scrollY); // still the old page's position at this point
      current = currentPath();
      setPath(current);
      cancelAnimationFrame(raf);
      restore(savedScroll(current));
    };
    window.addEventListener("hashchange", onChange);
    return () => {
      window.removeEventListener("hashchange", onChange);
      cancelAnimationFrame(raf);
    };
  }, []);
  return path;
}

// Replays queued offline writes and keeps the server's idea of "today" in the phone's timezone.
async function sync() {
  const { sent, dropped, error } = await flushOutbox();
  const entries = (n: number) => `${n} offline ${n === 1 ? "entry" : "entries"}`;
  if (dropped) toast(`${sent ? `Synced ${entries(sent)}, but ` : ""}${entries(dropped)} couldn't be saved: ${error}`, undefined, 10000);
  else if (sent) toast(`Synced ${entries(sent)}`);
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const profile = await get<Record<string, string>>("/profile");
    if (tz && profile.timezone !== tz) await send("PUT", "/profile", { timezone: tz });
  } catch {
    // offline; try next time
  }
}

export default function App() {
  const [authed, setAuthed] = useState(() => Boolean(getToken()));
  const path = usePath();
  const route = path.split("?")[0] || "today";
  const [message, setMessage] = useState<ToastMessage | null>(null);
  const [coachMore, setCoachMore] = useState(coachInMore);
  const coach = useCoachEnabled() === true;
  const [link, setLink] = useState(pendingSetupToken);
  const [linkFailed, setLinkFailed] = useState<{ notice: string; retry: string } | null>(null);
  const [welcome, setWelcome] = useState(false);

  useEffect(() => {
    const onSetup = () => setLink(pendingSetupToken());
    window.addEventListener("climb:setup", onSetup);
    return () => window.removeEventListener("climb:setup", onSetup);
  }, []);

  // A new, empty account gets the welcome steps. One with data never does, and isn't asked about again.
  useEffect(() => {
    let live = true;
    const state = { authed, link, done: setupDone(), pending: pendingCount() };
    void welcomeDue(state, () => sendNow<{ fresh: boolean }>("GET", "/setup"), markSetupDone).then((due) => {
      if (live && due) setWelcome(true);
    });
    return () => {
      live = false;
    };
  }, [authed, link]);

  useEffect(() => {
    const onAuth = () => setAuthed(false);
    const onToast = (e: Event) => setMessage((e as CustomEvent<ToastMessage>).detail);
    const onOnline = () => void sync();
    const onPrefs = () => setCoachMore(coachInMore());
    window.addEventListener("climb:auth", onAuth);
    window.addEventListener("climb:toast", onToast);
    window.addEventListener("online", onOnline);
    window.addEventListener("climb:prefs", onPrefs);
    return () => {
      window.removeEventListener("climb:auth", onAuth);
      window.removeEventListener("climb:toast", onToast);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("climb:prefs", onPrefs);
    };
  }, []);

  useEffect(() => {
    if (!authed) return;
    void sync();
    // The coach switch may have been changed on another device.
    const check = () => {
      if (document.visibilityState === "visible") void refreshCoachSwitch();
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
    };
  }, [authed]);

  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => setMessage(null), message.ms ?? (message.action ? 6000 : 2500)); // time to reach for undo
    return () => clearTimeout(id);
  }, [message]);

  const toastView = message && (
    <div className="toast" role="status">
      {message.message}
      {message.action && (
        <button
          className="toast-action"
          onClick={() => {
            message.action!.run();
            setMessage(null);
          }}
        >
          {message.action.label}
        </button>
      )}
    </div>
  );

  if (link !== null) {
    return (
      <SetupLink
        token={link}
        onDone={(outcome) => {
          clearSetupToken();
          setLink(null);
          if (outcome === "signed-in") setAuthed(true);
          if (outcome !== "rejected" && outcome !== "offline") return;
          const notice =
            outcome === "rejected"
              ? "That setup link didn't work. Ask for a new one, or paste your app token."
              : "No connection, so the setup link couldn't be checked. Try again with signal.";
          if (authed) toast(notice, undefined, 8000);
          else setLinkFailed({ notice, retry: outcome === "offline" ? link : "" });
        }}
      />
    );
  }

  if (!authed) return <TokenScreen failed={linkFailed} onDone={() => setAuthed(true)} />;

  if (welcome) {
    return (
      <>
        <Welcome
          onDone={() => {
            markSetupDone();
            setWelcomedOn(localToday());
            setWelcome(false);
            location.hash = "#/today";
          }}
        />
        {toastView}
      </>
    );
  }

  const Page = ROUTES[route] ?? Today;
  const activeTab = activeTabFor(route, coachMore || !coach, MORE_ROUTES);

  return (
    <>
      <main key={path}>
        <Page />
      </main>
      {pendingCount() > 0 && <div className="pending">{pendingCount()} unsynced</div>}
      {toastView}
      <nav className="tabbar">
        {tabsFor(coachMore, coach).map((t) => (
          <a key={t.route} href={`#/${t.route}`} className={t.route === activeTab ? "on" : ""}>
            <span className="tab-icon" aria-hidden>{t.icon}</span>
            {t.label}
          </a>
        ))}
      </nav>
    </>
  );
}

function TokenScreen({ failed, onDone }: { failed: { notice: string; retry: string } | null; onDone: () => void }) {
  const [value, setValue] = useState(failed?.retry || (getToken() ?? ""));
  const [error, setError] = useState<string | null>(failed?.notice ?? null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    const other = otherLinkHost(value, location.host);
    if (other) return setError(`That setup link is for ${other}, not this app. Open it there, or paste this app's token.`);
    setBusy(true);
    try {
      const token = tokenFromInput(value);
      await checkToken(token);
      setToken(token);
      onDone();
    } catch (e) {
      setError(e instanceof TypeError ? "No connection - try again with signal." : "That token didn't work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>Climb Log</h1>
        <p className="muted">
          {isStandalone()
            ? "Paste the sign-in code you copied, your setup link or your app token."
            : "Open your setup link, or paste it or your app token (the APP_TOKEN secret) here."}{" "}
          You only need to do this once on this phone.
        </p>
      </header>
      <div className="form">
        <input type="password" autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="App token or setup link" />
        {error && <p className="error">{error}</p>}
        <button className="btn primary block" disabled={!value.trim() || busy} onClick={submit}>Continue</button>
      </div>
    </div>
  );
}
