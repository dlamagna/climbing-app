// Connecting a Claude account as coach (#148): the setup steps, with an "Add a coach" button that opens
// Claude's add-connector dialog filled in (the owner) or the steps to add it by hand (a member), and the prompt that runs a review from a chat. The connector URL
// contains MCP_TOKEN, so it is fetched with sendNow, which keeps no offline copy.
import { useEffect, useState } from "react";
import { REVIEW_PROMPT_TEXT } from "../../worker/coachTopics";
import { sendNow, toast, useApi } from "../api";
import { CONNECTOR_NAME, type ConnectorStatus, claudeConnectorLink } from "../connector";
import { Card } from "./ui";

export async function copy(text: string, what: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
    return true;
  } catch {
    return false;
  }
}

// The prompt is shown too, so it can be selected by hand where copying isn't allowed.
function ReviewPrompt() {
  return (
    <>
      <code className="block-code">{REVIEW_PROMPT_TEXT}</code>
      <button type="button" className="btn block" onClick={async () => (await copy(REVIEW_PROMPT_TEXT, "Prompt")) || toast("Couldn't copy. Select the text instead")}>
        Copy the review prompt
      </button>
    </>
  );
}

export function RunFromChat() {
  return (
    <Card title="Run a review">
      <p className="small">Paste this into a new chat in your Claude account to run a review now.</p>
      <ReviewPrompt />
    </Card>
  );
}

function ConnectorButtons() {
  const [data, setData] = useState<{ url: string | null; problem?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState(false);

  useEffect(() => {
    sendNow<{ url: string | null; problem?: string }>("GET", "/coach/connector/url").then(setData, (e) =>
      setError(e instanceof TypeError ? "Adding a coach needs a connection." : (e as Error).message),
    );
  }, []);

  if (error) return <p className="error small">{error}</p>;
  if (!data) return <p className="muted small">Loading…</p>;
  const { url } = data;
  if (!url) return <p className="muted small">{data.problem ?? "No connector URL yet: set the MCP_TOKEN secret on your server (see the README)."}</p>;

  return (
    <div className="form">
      <a className="btn primary block" href={claudeConnectorLink(url)} target="_blank" rel="noreferrer">
        Add a coach
      </a>
      <button type="button" className="btn block" onClick={async () => (await copy(url, "Connector URL")) || setShow(true)}>
        Copy the connector URL
      </button>
      {show && <code className="block-code">{url}</code>}
      <p className="muted small">The URL is a password to your training data. Only paste it into your own Claude account. Adding it also leaves it in this browser's history.</p>
    </div>
  );
}

// The owner adds the connector with the button above the URL; the app fills the dialog in for them.
function ButtonSteps() {
  return (
    <>
      <li>
        Tap <strong>Add a coach</strong>. Claude opens in your browser; sign in if it asks.
      </li>
      <li>
        Check the name and URL, which are filled in for you, and tap <strong>Add</strong>. Leave any advanced settings empty.
      </li>
    </>
  );
}

// A member has no button: the app only stores a hash of their token, so it can't show their URL (#237).
function ByHandSteps() {
  return (
    <>
      <li>
        On claude.ai, go to Customize → Connectors and choose <strong>Add custom connector</strong>.
      </li>
      <li>
        Enter the name "{CONNECTOR_NAME}", paste the connector URL the app's owner sent you with your setup link, and tap <strong>Add</strong>.
        Leave any advanced settings empty.
      </li>
    </>
  );
}

// Once a connector has been used (Settings; the Coach tab then shows the full tab), only the buttons stay.
export function AddCoach() {
  const { data, error } = useApi<ConnectorStatus>("/coach/connector");
  if (!data && !error) return null;
  if (data?.used) {
    return (
      <Card title="Coach">
        <p className="small">Connected: Claude has used this copy's connector.</p>
        <ConnectorButtons />
      </Card>
    );
  }
  // Only an explicit false: without an answer, or one saved before it had this field, show the owner's steps.
  const byHand = data?.urlShown === false;
  return (
    <>
      <Card title="Add a coach">
        <p className="small">Your coach is your own Claude account, free or paid. It reads your log and writes your plan and notes.</p>
        <ol className="steps">
          {byHand ? <ByHandSteps /> : <ButtonSteps />}
          <li>Start a new chat, check that {CONNECTOR_NAME} is switched on under connectors, and send the first review prompt below.</li>
          <li>Come back here. The Coach page fills in once Claude has used the connector.</li>
        </ol>
        {byHand ? (
          <p className="muted small">The URL is a password to your training data. Only paste it into your own Claude account.</p>
        ) : (
          <>
            <ConnectorButtons />
            <p className="small">
              <strong>If the dialog doesn't open filled in:</strong> on claude.ai go to Customize → Connectors, choose Add custom connector,
              and paste the name "{CONNECTOR_NAME}" and the copied URL.
            </p>
          </>
        )}
        <p className="small">
          <strong>Free account:</strong> one custom connector is allowed, so remove any other one first.
        </p>
        <p className="small">
          <strong>Pro or Max:</strong> the same steps. <strong>Team or Enterprise:</strong> an owner of your organisation may have to add it.
        </p>
      </Card>
      <Card title="First review">
        <p className="small">Send this in the new chat.</p>
        <ReviewPrompt />
      </Card>
    </>
  );
}
