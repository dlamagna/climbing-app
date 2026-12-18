// Automatic coach reviews from inside the app (#149), for Claude accounts with Claude Code routines (a paid plan):
// the steps to create the routine, its prompt ready to copy, and a form for its API trigger. The URL and token
// are saved in this copy's database; the token is only ever sent to the server, never shown or stored on the phone.
import { useState } from "react";
import { ROUTINE_PROMPT_TEXT } from "../../worker/coachTopics";
import { sendNow, toast, useApi } from "../api";
import { Card } from "./ui";

export interface RoutineSetupStatus {
  source: "secrets" | "app" | null; // where the review's trigger comes from
  triage: boolean; // the owner's deployment; added instances get the coach review only
}

const ROUTINES_URL = "https://claude.ai/code/routines";
const TRIGGER_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/;

export const validTriggerUrl = (s: string) => TRIGGER_URL.test(s.trim());

const offline = (e: unknown) => (e instanceof TypeError ? "You're offline, so that couldn't be done." : (e as Error).message);

export function RoutineSetup() {
  const { data, reload } = useApi<RoutineSetupStatus>("/coach/routine-setup");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "remove" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  if (!data) return null;

  async function run(kind: "save" | "test" | "remove", fn: () => Promise<void>) {
    setBusy(kind);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage(offline(e));
    } finally {
      setBusy(null);
    }
  }

  const save = () =>
    run("save", async () => {
      await sendNow("PUT", "/coach/routine-setup", { url: url.trim(), token: token.trim() });
      setUrl("");
      setToken("");
      toast("Saved");
      reload();
    });
  const test = () =>
    run("test", async () => {
      await sendNow("POST", "/coach/routine-setup/test");
      setMessage("Started a review. It usually takes a few minutes; check claude.ai/code for the session.");
    });
  const remove = () =>
    run("remove", async () => {
      if (!confirm("Remove the saved trigger? Logging a session will no longer start a review.")) return;
      await sendNow("DELETE", "/coach/routine-setup");
      reload();
    });

  const ready = validTriggerUrl(url) && token.trim().length > 0;
  return (
    <Card title="Automatic reviews">
      {data.source ? (
        <>
          <p className="small">
            <span className="tag status done">on</span> Logging a training session starts the coach review.
            {data.source === "secrets" ? " The trigger is set in the server settings." : ""}
          </p>
          <div className="form">
            <button type="button" className="btn block" disabled={busy !== null} onClick={test}>
              {busy === "test" ? "Starting…" : "Test: start a review now"}
            </button>
            {data.source === "app" && (
              <button type="button" className="btn block" disabled={busy !== null} onClick={remove}>
                Remove the trigger
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="muted small">
          Off. Needs a Claude plan with Claude Code routines. Without it, run a review from a chat (above).
        </p>
      )}
      {data.source !== "secrets" && (
        <details>
          <summary className="small">{data.source ? "Replace the trigger" : "Set up automatic reviews"}</summary>
          <ol className="steps small">
            <li>
              Open <a href={ROUTINES_URL} target="_blank" rel="noreferrer">claude.ai/code/routines</a> and create a routine. Add the Climb Log
              connector and paste the prompt below. Leave the schedule empty.
            </li>
            <li>Add an API trigger to the routine and generate its token. It is shown once.</li>
            <li>Paste the trigger URL and the token here, save, then press the test button.</li>
          </ol>
          <code className="block-code">{ROUTINE_PROMPT_TEXT}</code>
          <button
            type="button"
            className="btn block"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(ROUTINE_PROMPT_TEXT);
                toast("Prompt copied");
              } catch {
                toast("Couldn't copy. Select the text instead");
              }
            }}
          >
            Copy the routine prompt
          </button>
          <div className="form">
            <label>
              Trigger URL
              <input type="url" inputMode="url" autoComplete="off" placeholder="https://api.anthropic.com/v1/claude_code/routines/trig_…/fire" value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
            <label>
              Token
              <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
            </label>
            {url.trim() !== "" && !validTriggerUrl(url) && <p className="error small">Only Anthropic routine trigger URLs are accepted.</p>}
            <button type="button" className="btn primary block" disabled={!ready || busy !== null} onClick={save}>
              {busy === "save" ? "Saving…" : "Save"}
            </button>
          </div>
        </details>
      )}
      {message && <p className="small">{message}</p>}
      {!data.triage && <p className="muted small">The issue worker is not available on this copy.</p>}
    </Card>
  );
}
