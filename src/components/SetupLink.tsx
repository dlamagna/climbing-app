// Signs in from a setup link (#150). A token already on this phone is only replaced after asking, unless it no
// longer works.
import { useEffect, useState } from "react";
import { checkToken, getToken, setToken } from "../api";
import { checkSetupLink } from "../setup";

export function SetupLink({ token, onDone }: { token: string; onDone: (outcome: "signed-in" | "kept" | "rejected" | "offline") => void }) {
  const [ask, setAsk] = useState(false);

  useEffect(() => {
    let live = true;
    setAsk(false);
    void checkSetupLink(token, getToken(), checkToken).then((outcome) => {
      if (!live) return;
      if (outcome === "ask") return setAsk(true);
      if (outcome === "use") setToken(token);
      onDone(outcome === "use" || outcome === "same" ? "signed-in" : outcome);
    });
    return () => {
      live = false;
    };
    // onDone changes on every render of the app; the link is checked once per token.
  }, [token]);

  if (!ask) return <div className="page narrow"><p className="muted">Signing in…</p></div>;

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>Switch sign-in?</h1>
        <p className="muted">This phone is already signed in with a different token. Use the one from the setup link instead?</p>
      </header>
      <button type="button" className="btn primary block" onClick={() => (setToken(token), onDone("signed-in"))}>
        Use the link's token
      </button>
      <button type="button" className="btn block" onClick={() => onDone("kept")}>
        Keep the current one
      </button>
    </div>
  );
}
