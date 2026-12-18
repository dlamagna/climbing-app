import { type APIRequestContext, expect, test as base } from "@playwright/test";
import { APP_TOKEN } from "./env.mjs";

const auth = { Authorization: `Bearer ${APP_TOKEN}` };

// Empties what the tests create (sessions, check-ins, timer runs) through the app's own API, so every test
// starts from an empty log. The seeded timer presets are kept.
async function emptyLog(request: APIRequestContext) {
  const res = await request.get("/api/history?from=2000-01-01&to=2100-01-01", { headers: auth });
  expect(res.ok()).toBeTruthy();
  const log = (await res.json()) as { sessions: { id: number }[]; checkins: { date: string }[]; hangs: { id: number }[] };
  for (const s of log.sessions) await request.delete(`/api/sessions/${s.id}`, { headers: auth });
  for (const c of log.checkins) await request.delete(`/api/checkins/${c.date}`, { headers: auth });
  for (const h of log.hangs) await request.delete(`/api/hangs/${h.id}`, { headers: auth });
  const after = await request.get("/api/history?from=2000-01-01&to=2100-01-01", { headers: auth });
  const rest = (await after.json()) as { sessions: unknown[]; checkins: unknown[]; hangs: unknown[] };
  expect(rest.sessions.length + rest.checkins.length + rest.hangs.length).toBe(0);
}

export const test = base.extend<{ app: void }>({
  app: [
    async ({ page, request }, use) => {
      await emptyLog(request);
      // Signed in, and past the first-run welcome steps (not what these tests are about).
      await page.addInitScript((token) => {
        localStorage.setItem("climb.token", JSON.stringify(token));
        localStorage.setItem("climb.setupDone", "1");
      }, APP_TOKEN);
      await use();
    },
    { auto: true },
  ],
});

export { expect };
