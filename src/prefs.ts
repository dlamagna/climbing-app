// Settings kept on this phone only (not synced, not read by Claude). Storage can throw (private mode,
// blocked site data); the defaults apply then.

const POPUPS_KEY = "climb.popups";

// Pop-ups such as the weekly "which days will you climb" question (#54). On unless switched off (#56).
export function popupsEnabled(): boolean {
  try {
    return localStorage.getItem(POPUPS_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setPopupsEnabled(on: boolean) {
  try {
    if (on) localStorage.removeItem(POPUPS_KEY);
    else localStorage.setItem(POPUPS_KEY, "off");
  } catch {
    // stays at the default
  }
}

const WELCOMED_KEY = "climb.welcomed";

// The day the welcome steps (#150) were closed here. The weekly pop-up waits until the next day, so it doesn't
// ask about climbing days straight after the welcome step did.
export function welcomedOn(): string | null {
  try {
    return localStorage.getItem(WELCOMED_KEY);
  } catch {
    return null;
  }
}

export function setWelcomedOn(date: string) {
  try {
    localStorage.setItem(WELCOMED_KEY, date);
  } catch {
    // the pop-up just shows today
  }
}

const REVIEW_DISMISSED_KEY = "climb.reviewDismissed";

// The automatic review start (routine_starts id) whose "did not complete" prompt was dismissed (#94).
export function dismissedReview(): number | null {
  try {
    const n = Number(localStorage.getItem(REVIEW_DISMISSED_KEY));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function dismissReview(startId: number) {
  try {
    localStorage.setItem(REVIEW_DISMISSED_KEY, String(startId));
  } catch {
    // the prompt shows again next time
  }
}

const COACH_IN_MORE_KEY = "climb.coachInMore";

// Coach lives under More (#99) unless switched back into the bottom tab bar.
export function coachInMore(): boolean {
  try {
    return localStorage.getItem(COACH_IN_MORE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setCoachInMore(on: boolean) {
  try {
    if (on) localStorage.removeItem(COACH_IN_MORE_KEY);
    else localStorage.setItem(COACH_IN_MORE_KEY, "off");
  } catch {
    // stays at the default
  }
  window.dispatchEvent(new Event("climb:prefs"));
}
