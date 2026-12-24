// #149 automatic coach reviews set up in the app: the saved trigger, where it is used and where it must not show.
// Real SQL on an in-memory SQLite behind a minimal D1 shim; Claude's fire endpoint is stubbed. Made-up values only.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER_ID, type UserEnv, userEnv } from "./requestDb";
import { isUserTable } from "./export";
import { resetCooldowns, reviewSource, routinesAvailable, fireRoutine } from "./routines";
import { parseTrigger, removeTrigger, saveTrigger } from "./routineSecrets";
import { setCoachEnabled } from "./coachSwitch";
import { startFromApp } from "./autoStart";

type Value = string | number | null;
function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: Value[] = []) => ({
    sql,
    bind: (...p: Value[]) => stmt(sql, p),
    first: async () => (db.prepare(sql).get(...params) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
  });
  return { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
}

const URL_OK = "https://api.anthropic.com/v1/claude_code/routines/trig_saved1/fire";
const TOKEN = "t".repeat(24); // low entropy on purpose: the secret scanner must not flag it
let sqlite: DatabaseSync;
let env: UserEnv;

beforeEach(() => {
  resetCooldowns();
  sqlite = new DatabaseSync(":memory:");
  const dir = join(import.meta.dirname, "..", "migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(join(dir, f), "utf8"));
  env = userEnv({ DB: d1(sqlite) } as unknown as UserEnv, OWNER_ID);
});
afterEach(() => vi.unstubAllGlobals());

describe("parseTrigger", () => {
  it("#149 accepts an Anthropic routine URL with a token", () => {
    expect(parseTrigger({ url: ` ${URL_OK} `, token: ` ${TOKEN} ` })).toEqual({ url: URL_OK, token: TOKEN });
  });
  it("#149 refuses other hosts, paths and a missing token", () => {
    for (const url of [
      "https://example.com/v1/claude_code/routines/trig_a/fire",
      "http://api.anthropic.com/v1/claude_code/routines/trig_a/fire",
      "https://api.anthropic.com.evil.test/v1/claude_code/routines/trig_a/fire",
      "https://api.anthropic.com/v1/messages",
      "",
    ]) {
      expect(() => parseTrigger({ url, token: TOKEN }), url).toThrow(/routine trigger URL/);
    }
    expect(() => parseTrigger({ url: URL_OK, token: "" })).toThrow(/token/);
    expect(() => parseTrigger({ url: URL_OK, token: "a b" })).toThrow(/token/);
    expect(() => parseTrigger(null)).toThrow();
  });
});

describe("saved trigger", () => {
  beforeEach(() => setCoachEnabled(env.DB, true));

  it("#149 makes the review available, fires with the saved token, and can be removed", async () => {
    expect(await routinesAvailable(env)).toEqual({ review: false, worker: false });
    await saveTrigger(env.DB, { url: URL_OK, token: TOKEN });
    expect(await routinesAvailable(env)).toEqual({ review: true, worker: false });
    expect(await reviewSource(env)).toBe("app");
    const calls: { url: string; auth: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, auth: (init.headers as Record<string, string>).Authorization });
      return new Response(JSON.stringify({ claude_code_session_url: "https://claude.ai/code/s1" }));
    });
    expect(await startFromApp(env, "review")).toEqual({ session_url: "https://claude.ai/code/s1" });
    expect(calls).toEqual([{ url: URL_OK, auth: `Bearer ${TOKEN}` }]);
    await removeTrigger(env.DB);
    expect(await routinesAvailable(env)).toEqual({ review: false, worker: false });
    expect(await reviewSource(env)).toBeNull();
  });

  it("#149 saving again replaces the trigger", async () => {
    await saveTrigger(env.DB, { url: URL_OK, token: TOKEN });
    await saveTrigger(env.DB, { url: URL_OK.replace("saved1", "saved2"), token: "other" });
    const rows = sqlite.prepare("SELECT url, token FROM _routine_secrets").all();
    expect(rows).toEqual([{ url: URL_OK.replace("saved1", "saved2"), token: "other" }]);
  });

  it("#149 worker secrets win over the saved trigger", async () => {
    await saveTrigger(env.DB, { url: URL_OK, token: TOKEN });
    const withSecrets = { ...env, COACH_REVIEW_FIRE_URL: URL_OK.replace("saved1", "secret1"), COACH_REVIEW_FIRE_TOKEN: "from-secrets" } as UserEnv;
    expect(await reviewSource(withSecrets)).toBe("secrets");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (urls.push(url), new Response("{}")));
    await fireRoutine(withSecrets, "review");
    expect(urls).toEqual([URL_OK.replace("saved1", "secret1")]);
  });

  it("#149 is refused while the Claude coach switch is off, and nothing fires", async () => {
    await setCoachEnabled(env.DB, false);
    await expect(saveTrigger(env.DB, { url: URL_OK, token: TOKEN })).rejects.toThrow(/turned off/);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM _routine_secrets").get()).toEqual({ n: 0 });
    sqlite.prepare("INSERT INTO _routine_secrets (routine, url, token) VALUES ('review', ?, ?)").run(URL_OK, TOKEN);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(startFromApp(env, "review")).rejects.toThrow(/turned off/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("#149 an added instance never gets the issue worker, even with its secrets set", async () => {
    const instance = {
      ...env,
      INSTANCE_ID: "u2",
      ISSUE_WORKER_FIRE_URL: URL_OK.replace("saved1", "worker1"),
      ISSUE_WORKER_FIRE_TOKEN: "t",
    } as UserEnv;
    await saveTrigger(instance.DB, { url: URL_OK, token: TOKEN });
    expect(await routinesAvailable(instance)).toEqual({ review: true, worker: false });
    await expect(fireRoutine(instance, "worker")).rejects.toThrow(/isn't set up/);
  });
});

describe("the token stays private", () => {
  it("#149 the table is not a user table, so exports and get_schema leave it out", () => {
    expect(isUserTable("_routine_secrets")).toBe(false);
  });
});
