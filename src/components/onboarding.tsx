// What a new user sees (#150): the home-screen steps (also under Profile & settings) and the two welcome
// steps. HostingNotice, who can read the data, is shown under Profile & settings.
import { useState } from "react";
import { getToken, savedToast, send, toast } from "../api";
import { WEEKDAYS, isStandalone, setupProfile } from "../setup";
import { Card, Field, MultiChips } from "./ui";

export function HostingNotice() {
  return (
    <p className="muted small">
      Whoever hosts this app can read everything stored in it: sessions, check-ins, injuries and profile. If that isn't you, only log what
      you're happy for them to see.
    </p>
  );
}

export function ClaudeUses() {
  return (
    <>
      <p className="small">You can use Claude to:</p>
      <ul className="small">
        <li>Ask how to train today</li>
        <li>Write and adjust your training plan</li>
        <li>Spot patterns, like how sleep affects your sessions</li>
      </ul>
    </>
  );
}

function ClaudeSetup() {
  return (
    <Card title="Set up Claude (optional)">
      <p className="small">
        Claude can be your climbing coach. It is <strong>turned off by default</strong>, and the app works without it.
      </p>
      <ClaudeUses />
      <p className="small">To turn it on:</p>
      <ol className="steps">
        <li>
          Go to <strong>More → Profile & settings</strong>.
        </li>
        <li>
          Under <strong>Claude coach</strong>, tap <strong>On</strong>.
        </li>
        <li>Follow the steps that appear to connect your Claude account. A free account works.</li>
      </ol>
    </Card>
  );
}

export function HomeScreenSteps() {
  const [shown, setShown] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(getToken() ?? "");
      toast("Sign-in code copied");
    } catch {
      setShown(true); // no clipboard access: show it, to be copied by hand
    }
  }

  return (
    <>
      <ol className="steps">
        <li>
          Copy your sign-in code. The home screen app may not know you're signed in here (on Android with Chrome it usually does).
          <button type="button" className="btn block" onClick={copy}>
            Copy sign-in code
          </button>
          {shown && <input readOnly aria-label="Sign-in code" value={getToken() ?? ""} onFocus={(e) => e.target.select()} />}
        </li>
        <li>
          On iPhone, open this page in Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. On Android, open the
          browser menu and tap <strong>Add to Home screen</strong> or <strong>Install app</strong>.
        </li>
        <li>Open Climb from the home screen. If it asks you to sign in, paste the code.</li>
      </ol>
      <p className="muted small">The code works like a password: paste it only into this app.</p>
    </>
  );
}

// Every step can be skipped. The home-screen step comes first, as the home-screen app may need its own sign-in.
export function Welcome({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<"home" | "profile">(() => (isStandalone() ? "profile" : "home"));
  const [goal, setGoal] = useState("");
  const [days, setDays] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";

  async function save() {
    setBusy(true);
    try {
      const values = setupProfile(goal, days, timezone);
      if (Object.keys(values).length) savedToast(await send("PUT", "/profile", values), "Profile saved");
      onDone();
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="page narrow welcome">
      <header className="page-head">
        <h1>Welcome to Climb Log</h1>
        <p className="muted">{step === "home" ? "Keep it one tap away on your phone." : "A few things about you. All optional."}</p>
      </header>
      {step === "home" ? (
        <>
          <Card title="Add it to your home screen">
            <HomeScreenSteps />
          </Card>
          <ClaudeSetup />
          <button type="button" className="btn primary block" onClick={() => setStep("profile")}>
            Next
          </button>
        </>
      ) : (
        <div className="form">
          <Field label="Goal" hint="optional">
            <textarea rows={2} value={goal} placeholder="e.g. Climb harder boulders by spring" onChange={(e) => setGoal(e.target.value)} />
          </Field>
          <Field label="Climbing days" hint="the days you usually climb">
            <MultiChips options={WEEKDAYS.map((d) => ({ value: d as string, label: d }))} value={days} onChange={setDays} />
          </Field>
          <Field label="Timezone" hint="taken from this phone and kept up to date">
            <p>{timezone || "Unknown"}</p>
          </Field>
          <ClaudeSetup />
          <button type="button" className="btn primary block" disabled={busy} onClick={save}>
            Save and start
          </button>
        </div>
      )}
      <button type="button" className="link" onClick={onDone}>
        Skip setup
      </button>
      <p className="muted small">You can fill in more later under More → Profile & settings.</p>
    </div>
  );
}
