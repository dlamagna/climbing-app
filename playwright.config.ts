import { defineConfig, devices } from "@playwright/test";
import { BASE_URL } from "./e2e/env.mjs";

// Browser tests: the built app (dist/) served by a local worker with an empty local database (e2e/serve.mjs).
// One worker, because the tests share that one database; each test empties it first (e2e/fixtures.ts).
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: BASE_URL,
    timezoneId: "UTC",
    locale: "en-GB",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...devices["Pixel 7"],
  },
  webServer: {
    command: "node e2e/serve.mjs",
    url: BASE_URL,
    reuseExistingServer: false, // always a fresh, empty database
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
