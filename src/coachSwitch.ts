// The "Claude coach" switch as the app knows it (worker/coachSwitch.ts holds the real value, per account).
// The last answer is kept on the phone, so the tab bar and pages don't wait for the server. undefined = not
// known yet: coach things stay hidden until it is.
import { useSyncExternalStore } from "react";
import { get, sendNow } from "./api";
import type { ConnectorStatus } from "./connector";

const KEY = "climb.coachEnabled";

function read(): boolean | undefined {
  try {
    const v = localStorage.getItem(KEY);
    return v === null ? undefined : v === "on";
  } catch {
    return undefined;
  }
}

let value = read();
let version = 0;
const listeners = new Set<() => void>();

export function setCoachSwitch(on: boolean | undefined) {
  version++;
  value = on;
  try {
    if (on === undefined) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // kept in memory
  }
  listeners.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
const snapshot = () => value;

export const useCoachEnabled = () => useSyncExternalStore(subscribe, snapshot, snapshot);

// Asks the server, e.g. after the switch was changed on another device. A status saved by an older app version
// has no `enabled`; a copy that had used a connector then is on.
export async function refreshCoachSwitch() {
  const asked = version;
  try {
    const status = await get<ConnectorStatus>("/coach/connector");
    if (asked === version) setCoachSwitch(status.enabled ?? status.used);
  } catch {
    // offline with nothing saved: keep what we had
  }
}

// Needs a connection: a switch flipped offline and replayed later could undo a newer choice.
export async function saveCoachSwitch(on: boolean) {
  await sendNow("PUT", "/coach/enabled", { enabled: on });
  setCoachSwitch(on);
  void refreshCoachSwitch(); // updates the saved status too
}
