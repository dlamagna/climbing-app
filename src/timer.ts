import type { Preset } from "./types";

export type PhaseKind = "prep" | "hang" | "rest" | "setrest";

export interface Phase {
  kind: PhaseKind;
  duration: number; // seconds
  set: number;
  rep: number;
}

export const PHASE_LABEL: Record<PhaseKind, string> = {
  prep: "Get ready",
  hang: "Hang",
  rest: "Rest",
  setrest: "Set rest",
};

export function buildPhases(p: Preset): Phase[] {
  const phases: Phase[] = [];
  if (p.prep_s > 0) phases.push({ kind: "prep", duration: p.prep_s, set: 1, rep: 1 });
  for (let set = 1; set <= p.sets; set++) {
    for (let rep = 1; rep <= p.reps; rep++) {
      phases.push({ kind: "hang", duration: p.on_s, set, rep });
      if (rep < p.reps) {
        if (p.off_s > 0) phases.push({ kind: "rest", duration: p.off_s, set, rep: rep + 1 });
      } else if (set < p.sets && p.set_rest_s > 0) {
        phases.push({ kind: "setrest", duration: p.set_rest_s, set: set + 1, rep: 1 });
      }
    }
  }
  return phases;
}

export const totalSeconds = (p: Preset) => buildPhases(p).reduce((acc, ph) => acc + ph.duration, 0);

// Seconds actually spent hanging and resting: spent[i] is how long phase i ran (full length if it ran
// out, less if it was skipped or the run was stopped in it). Pauses aren't in it, and neither is the
// get-ready countdown.
export function activeSeconds(phases: Phase[], spent: number[]): number {
  return phases.reduce((acc, ph, i) => acc + (ph.kind === "prep" ? 0 : Math.max(0, Math.min(ph.duration, spent[i] ?? 0))), 0);
}

// Where the rewind button goes (#100). Early in a phase (under a second in) it steps back to the previous
// phase; otherwise it restarts the current one, so pressing it twice in a row goes back one section.
export function rewindTarget(index: number, elapsedSec: number): number {
  return elapsedSec < 1 && index > 0 ? index - 1 : index;
}

// Whole minutes for the logged session (sessions.duration_min is an integer >= 1).
export const sessionMinutes = (sec: number) => Math.max(1, Math.round(sec / 60));

export function clock(s: number): string {
  if (s < 60) return String(s);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// Web Audio beeps. iOS only allows audio after a user gesture, so call unlock() from a tap. The context can
// also be suspended again later (backgrounded page, phone call), so every beep tries to resume it first.
export class Beeper {
  private ctx: AudioContext | null = null;

  private ensure(): AudioContext | null {
    try {
      if (this.ctx && this.ctx.state === "closed") this.ctx = null;
      this.ctx ??= new AudioContext();
      // "interrupted" is Safari's state after a call or the lock screen.
      if (this.ctx.state !== "running") void this.ctx.resume().catch(() => {});
      return this.ctx;
    } catch {
      this.ctx = null;
      return null;
    }
  }

  unlock() {
    try {
      // Safari: play through the silent switch, like a workout app would.
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = "playback";
    } catch {
      /* not supported */
    }
    const ctx = this.ensure();
    if (!ctx) return;
    try {
      // A one-sample silent buffer finishes unlocking on older iOS.
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      /* the context stays; the next beep tries again */
    }
  }

  beep(freq: number, ms: number, volume = 0.35) {
    const ctx = this.ensure();
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      const dur = ms / 1000;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(volume, t + 0.01);
      gain.gain.setValueAtTime(volume, t + Math.max(0.01, dur - 0.02));
      gain.gain.linearRampToValueAtTime(0, t + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    } catch {
      /* a failed beep must not stop the timer */
    }
  }

  countdown = () => this.beep(660, 120);
  hang = () => this.beep(990, 450);
  rest = () => this.beep(440, 350);
  done = () => [0, 220, 440].forEach((d) => setTimeout(() => this.beep(880, 160), d));
}

// Keeps the screen on while the timer runs (iOS 16.4+). Silently does nothing where unsupported.
export class ScreenLock {
  private lock: WakeLockSentinel | null = null;
  private wanted = false;

  private onVisible = () => {
    if (this.wanted && document.visibilityState === "visible") void this.acquire();
  };

  private async acquire() {
    try {
      this.lock = (await navigator.wakeLock?.request("screen")) ?? null;
    } catch {
      this.lock = null;
    }
  }

  async start() {
    this.wanted = true;
    document.addEventListener("visibilitychange", this.onVisible);
    await this.acquire();
  }

  stop() {
    this.wanted = false;
    document.removeEventListener("visibilitychange", this.onVisible);
    void this.lock?.release().catch(() => {});
    this.lock = null;
  }
}

// The end-of-run screen's Done button (#83): the confirmation once every write for the run has finished.
// null while the run isn't stored (the screen stays open with a retry).
export type RunSaveState = "saving" | "saved" | "queued" | "skipped" | "error";
export function doneMessage(state: RunSaveState, mode: "warmup" | "training", minutes: number): string | null {
  if (state === "error" || state === "saving") return null;
  if (state === "skipped") return "Nothing saved - no hangs completed";
  const what = mode === "warmup" ? "Saved as a warm-up for today's climbing" : `Saved as a ${minutes} min hangboard session`;
  return state === "queued" ? `${what} offline - will sync later` : what;
}
