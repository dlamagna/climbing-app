// First-run setup (#150): the setup link (https://<host>/#setup=<APP_TOKEN>), signing in by pasting when a
// home-screen app doesn't share the browser's sign-in, and the welcome steps' small helpers.
//
// The token is a secret: it is read from the URL fragment (which browsers never send to the server), taken out of
// the address at once, and only ever sent in the Authorization header. Never log it or put it in a URL.

import { AuthError } from "./api";

const SETUP_HASH = /^#\/?setup=(.*)$/s;
const SETUP_IN_TEXT = /#\/?setup=([^&\s]*)/;

function decode(token: string): string {
  try {
    return decodeURIComponent(token).trim();
  } catch {
    return token.trim();
  }
}

// What was pasted into the sign-in box: a whole setup link, or the token itself.
export function tokenFromInput(text: string): string {
  const link = SETUP_IN_TEXT.exec(text);
  return link ? decode(link[1]) : text.trim();
}

// The host a pasted setup link is for, when it isn't this one (else null): its token belongs to another copy of the
// app, so it isn't sent here. A bare token or code has no host.
const LINK_HOST = /(?:https?:\/\/([^\s/?#]+)|^([^\s/?#:]+\.[^\s/?#]+))[^\s#]*#\/?setup=/i;

export function otherLinkHost(text: string, host: string): string | null {
  const match = LINK_HOST.exec(text.trim());
  const linked = (match?.[1] ?? match?.[2])?.toLowerCase();
  return linked && linked !== host.toLowerCase() ? linked : null;
}

export interface SetupWindow {
  location: { hash: string; pathname: string; search: string };
  history: { state: unknown; replaceState(data: unknown, unused: string, url: string): void };
  dispatchEvent(event: Event): boolean;
}

let pending: string | null = null;

export const pendingSetupToken = () => pending;
export const clearSetupToken = () => {
  pending = null;
};

// Run on start and on every hash change, before anything else reads the address. A setup fragment is removed
// whether or not its token is any good, and its token is kept in memory until the app has checked it.
export function captureSetupLink(win: SetupWindow = window) {
  const match = SETUP_HASH.exec(win.location.hash);
  if (!match) return;
  win.history.replaceState(win.history.state, "", win.location.pathname + win.location.search);
  const token = decode(match[1]);
  if (!token) return;
  pending = token;
  win.dispatchEvent(new Event("climb:setup"));
}

// use: sign in with the link's token. same: already signed in with it. ask: another working (or unchecked) token
// is stored, so the climber decides. rejected: the link's token is wrong. offline: it couldn't be checked.
export type LinkOutcome = "use" | "same" | "ask" | "rejected" | "offline";

export async function checkSetupLink(
  link: string,
  stored: string | null,
  check: (token: string) => Promise<unknown>,
): Promise<LinkOutcome> {
  if (link === stored) return "same";
  try {
    await check(link);
  } catch (e) {
    return e instanceof AuthError ? "rejected" : "offline";
  }
  if (!stored) return "use";
  try {
    await check(stored);
  } catch (e) {
    if (e instanceof AuthError) return "use"; // the stored token no longer works
  }
  return "ask";
}

// Opened from the home screen (or installed), rather than in a browser tab.
export const isStandalone = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

const DONE_KEY = "climb.setupDone";

// The welcome steps were finished or skipped here, or this account already had data. Storage can throw.
export function setupDone(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markSetupDone() {
  try {
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    // the server check still keeps the welcome away once there is data
  }
}

export interface WelcomeState {
  authed: boolean;
  link: string | null; // a setup link still being handled
  done: boolean; // setupDone()
  pending: number; // offline writes not sent yet
}

// Whether to show the welcome steps now. The server is only asked when this phone can't already tell, and an
// account with data is marked done so it is never asked about again. Offline: false, and ask again next time.
export async function welcomeDue(
  { authed, link, done, pending }: WelcomeState,
  fetchSetup: () => Promise<{ fresh: boolean }>,
  markDone: () => void,
): Promise<boolean> {
  if (!authed || link !== null || done || pending > 0) return false;
  let fresh: boolean;
  try {
    ({ fresh } = await fetchSetup());
  } catch {
    return false;
  }
  if (!fresh) markDone();
  return fresh;
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

// The profile entries saved by the welcome step; anything left empty is not sent, so nothing is overwritten
// with a blank. Climbing days go in weekly_availability, the field Profile & settings shows.
export function setupProfile(goal: string, days: readonly string[], timezone: string): Record<string, string> {
  const picked = WEEKDAYS.filter((d) => days.includes(d));
  return {
    ...(goal.trim() ? { goal: goal.trim() } : {}),
    ...(picked.length ? { weekly_availability: `Climbing days: ${picked.join(", ")}` } : {}),
    ...(timezone ? { timezone } : {}),
  };
}
