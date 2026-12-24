// Start the coach review or the issue worker: by hand from the app (Coach → Coach activity), or
// automatically after a training session is logged (worker/autoStart.ts).
// Both are Claude Code routines with an API trigger. Each trigger has its own URL and token, created
// at claude.ai/code/routines and stored as worker secrets, or (the review only) saved from the app's Coach tab
// (worker/routineSecrets.ts). A token can only start its own routine.
// See https://platform.claude.com/docs/en/api/claude-code/routines-fire

import type { UserEnv } from "./db";
import { BadRequest } from "./errors";
import { isAppOwner } from "./requestDb";
import { FIRE_URL, savedTrigger } from "./routineSecrets";

export const ROUTINE_NAMES = ["review", "worker"] as const;
export type RoutineName = (typeof ROUTINE_NAMES)[number];

const ROUTINES: Record<RoutineName, { label: string; url: keyof UserEnv; token: keyof UserEnv }> = {
  review: { label: "coach review", url: "COACH_REVIEW_FIRE_URL", token: "COACH_REVIEW_FIRE_TOKEN" },
  worker: { label: "issue worker", url: "ISSUE_WORKER_FIRE_URL", token: "ISSUE_WORKER_FIRE_TOKEN" },
};


// Each tap starts a new session (the endpoint has no idempotency key), so a second tap within a minute
// is refused. Best effort: the memory is per worker instance.
export const COOLDOWN_MS = 60_000;
const lastFired = new Map<string, number>(); // per user and routine

export const isRoutineName = (s: string): s is RoutineName => (ROUTINE_NAMES as readonly string[]).includes(s);

// The Worker secrets belong to the deployment's owner and win for them; everyone else only has the trigger they
// saved from the app (review only). The issue worker is the app owner's, never a member's or an added instance's.
type Config = { url: string; token: string; source: "secrets" | "app" };
async function config(env: UserEnv, name: RoutineName): Promise<Config | null> {
  if (name === "worker" && !isAppOwner(env)) return null;
  const url = env.isOwner ? (env[ROUTINES[name].url] as string | undefined)?.trim() : undefined;
  const token = env.isOwner ? (env[ROUTINES[name].token] as string | undefined)?.trim() : undefined;
  if (url && token && FIRE_URL.test(url)) return { url, token, source: "secrets" };
  if (name !== "review") return null;
  const saved = await savedTrigger(env.db).catch(() => null);
  return saved && FIRE_URL.test(saved.url) ? { ...saved, source: "app" } : null;
}

// Which routines can be run from the app.
export const routinesAvailable = async (env: UserEnv): Promise<Record<RoutineName, boolean>> => ({
  review: (await config(env, "review")) !== null,
  worker: (await config(env, "worker")) !== null,
});

// Where the review's trigger comes from, for the setup form.
export const reviewSource = async (env: UserEnv): Promise<"secrets" | "app" | null> => {
  const url = (env.COACH_REVIEW_FIRE_URL ?? "").trim();
  if (env.isOwner && url && (env.COACH_REVIEW_FIRE_TOKEN ?? "").trim() && FIRE_URL.test(url)) return "secrets";
  return (await config(env, "review")) ? "app" : null;
};

export const APP_START_TEXT = "Started from the app (Coach → Coach activity).";

export async function fireRoutine(
  env: UserEnv,
  name: RoutineName,
  now = Date.now(),
  text = APP_START_TEXT,
): Promise<{ session_url: string | null }> {
  const { label } = ROUTINES[name];
  const cfg = await config(env, name);
  if (!cfg) throw new BadRequest(`The ${label} isn't set up to run from the app (set it up under Coach, or see the README).`);
  const cooldown = `${env.db.userId}:${name}`;
  const last = lastFired.get(cooldown);
  if (last !== undefined && now - last < COOLDOWN_MS) throw new BadRequest(`The ${label} was started less than a minute ago.`);
  lastFired.set(cooldown, now);

  let res: Response;
  try {
    res = await fetch(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
      redirect: "manual", // the token is never forwarded anywhere else
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    lastFired.delete(cooldown);
    throw new BadRequest(`Couldn't reach Claude to start the ${label}. Try again in a moment.`);
  }
  if (!res.ok) {
    lastFired.delete(cooldown);
    throw new BadRequest(fireError(res.status, label, cfg.source));
  }
  const data = (await res.json().catch(() => ({}))) as { claude_code_session_url?: string };
  return { session_url: typeof data.claude_code_session_url === "string" ? data.claude_code_session_url : null };
}

export function fireError(status: number, label: string, source: "secrets" | "app" = "secrets"): string {
  switch (status) {
    case 400:
      return `Claude refused to start the ${label}. It may be paused at claude.ai/code/routines.`;
    case 401:
      return `The ${label}'s token was rejected. Generate a new one for its API trigger and ${source === "app" ? "save it under Coach → Automatic reviews" : "update the worker secret"}.`;
    case 403:
      return `This Claude account can't start routines over the API.`;
    case 404:
      return `The ${label} wasn't found. Check its trigger URL ${source === "app" ? "under Coach → Automatic reviews" : "in the worker secrets"}.`;
    case 429:
      return `The ${label} has been started too often this hour. Try again later.`;
    default:
      return `Claude couldn't start the ${label} (HTTP ${status}). Try again in a moment.`;
  }
}

// For tests: forget recent starts.
export const resetCooldowns = () => lastFired.clear();
