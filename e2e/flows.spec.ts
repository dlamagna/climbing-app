import type { Page } from "@playwright/test";
import { APP_TOKEN } from "./env.mjs";
import { expect, test } from "./fixtures";

// A session row in History's list. The month calendar above it has links with the same accessible name,
// so the row is picked by its list class.
const entryLink = (page: Page, type: string) => page.locator(".entry-link", { has: page.getByText(type, { exact: true }) });

// Made-up values only. Locators are by role and label, the way a person finds things on screen.

test("logs a session and shows it in History", async ({ page }) => {
  await page.goto("/#/log");
  const save = page.getByRole("button", { name: /Pick what and how hard/ });
  await expect(save).toBeDisabled();

  await page.getByRole("button", { name: "Boulder", exact: true }).click();
  await page.getByRole("radio", { name: "7", exact: true }).click();
  await page.getByPlaceholder("e.g. 6C, V5, 7a").fill("6B");
  await page.getByPlaceholder(/What you worked on/).fill("Test session: slab and overhangs");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByRole("status")).toContainText("Session logged");
  await expect(page).toHaveURL(/#\/today/);

  await page.getByRole("link", { name: "History" }).click();
  const entry = entryLink(page, "Boulder");
  await expect(entry).toContainText("90 min");
  await expect(entry).toContainText("effort 7");
  await expect(entry).toContainText("Test session: slab and overhangs");
});

test("saves the morning check-in", async ({ page }) => {
  await page.goto("/#/today");
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Morning check-in" }) });
  await expect(page.getByRole("button", { name: "Pick sleep quality and feeling" })).toBeDisabled();

  await card.getByRole("radio", { name: "Good", exact: true }).first().click(); // sleep quality
  await card.getByRole("radio", { name: "Fresh" }).click();
  await card.getByRole("radio", { name: "2", exact: true }).click(); // drinks yesterday
  await card.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Check-in done" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Morning check-in" })).toHaveCount(0);

  // It is stored, not only shown: it appears in History.
  await page.getByRole("link", { name: "History" }).click();
  await expect(page.getByText(/Sleep 7\.5h good · Fresh · 2 drinks · protein ok/)).toBeVisible();
});

test("runs the hangboard timer and saves the run", async ({ page }) => {
  // A fake, paused clock: the run only moves when the test advances it, so Pause is reachable however slow the machine is.
  const start = new Date("2026-06-15T08:00:00Z");
  await page.clock.install({ time: start });
  await page.goto("/#/timer");
  await page.clock.pauseAt(new Date(start.getTime() + 1000));
  await page.getByRole("radio", { name: "+ Custom" }).click();

  // A one-second run: no get-ready time, one hang of one second, no rest.
  const stepper = (field: string) => page.locator(".field", { has: page.getByText(field, { exact: true }) });
  const press = async (field: string, button: "Decrease" | "Increase", times: number) => {
    for (let i = 0; i < times; i++) await stepper(field).getByRole("button", { name: button }).click();
  };
  await press("Get ready", "Decrease", 2); // 10s -> 0s in steps of 5
  await press("Hang", "Decrease", 9); // 10s -> 1s
  await press("Reps", "Decrease", 5); // 6 -> 1
  await expect(page.locator(".summary")).toHaveText("1 × 1s on / 20s off");

  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Paused")).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();

  // Let the one-second hang run out.
  await page.clock.runFor(1500);
  await expect(page.getByRole("heading", { name: "Done" })).toBeVisible();
  await expect(page.getByText(/Saved to your log as a \d+ min hangboard session/)).toBeVisible();
  await page.getByRole("button", { name: "Save and close" }).click();
  await expect(page.getByRole("heading", { name: "Hangboard timer" })).toBeVisible();

  await page.getByRole("link", { name: "History" }).click();
  await expect(page.getByText(/Custom: 1\/1 hangs · 1s on/)).toBeVisible();
  await expect(entryLink(page, "Hangboard")).toBeVisible();
});

test("keeps an unsaved log form when switching pages", async ({ page }) => {
  await page.goto("/#/log");
  await page.getByRole("button", { name: "Lead", exact: true }).click();
  await page.getByRole("radio", { name: "8", exact: true }).click();
  await page.getByPlaceholder(/What you worked on/).fill("Half-written note");

  await page.getByRole("link", { name: "History" }).click();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await page.getByRole("link", { name: "Log", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Log session" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Lead", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("radio", { name: "8", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByPlaceholder(/What you worked on/)).toHaveValue("Half-written note");

  // "Clear form" throws the draft away.
  await page.getByRole("button", { name: "Clear form" }).click();
  await expect(page.getByPlaceholder(/What you worked on/)).toHaveValue("");
  await expect(page.getByRole("button", { name: "Pick what and how hard" })).toBeDisabled();
});

test("edits and deletes a History entry", async ({ page }) => {
  await page.goto("/#/log");
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await page.getByRole("radio", { name: "5", exact: true }).click();
  await page.getByPlaceholder(/What you worked on/).fill("Original note");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/#\/today/);

  await page.getByRole("link", { name: "History" }).click();
  const entry = entryLink(page, "Board");
  await expect(entry).toContainText("Original note");

  // Edit through the row's menu (the calendar above has its own, so look inside the day's list).
  const options = page.locator(".day").getByRole("button", { name: "Board session options" });
  await options.click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(page.getByRole("heading", { name: "Edit session" })).toBeVisible();
  const notes = page.getByPlaceholder(/What you worked on/);
  await expect(notes).toHaveValue("Original note");
  await notes.fill("Changed note");
  await page.getByRole("radio", { name: "8", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page).toHaveURL(/#\/history/);
  await expect(entry).toContainText("Changed note");
  await expect(entry).toContainText("effort 8");
  await expect(entry).toContainText("edited");

  // Delete it, accepting the confirmation.
  page.once("dialog", (dialog) => void dialog.accept());
  await options.click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByText(/Nothing logged in the last 8 weeks/)).toBeVisible();
  await expect(entry).toHaveCount(0);
});

test("History opens on time spent, with finger load still available", async ({ page }) => {
  await page.goto("/#/history");
  await expect(page.getByRole("heading", { name: "Weekly hours by type" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Hours by type" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("radio", { name: "Fingers / other" }).click();
  await expect(page.getByRole("heading", { name: "Weekly training load" })).toBeVisible();
});

test("shows which build the app is talking to under Profile & settings", async ({ page }) => {
  await page.goto("/#/settings");
  await expect(page.getByText("Version of 2031-02-27 23:06 UTC")).toBeVisible();
});

test("shows hours per gym and crag in History", async ({ page, request }) => {
  const today = new Date().toISOString().slice(0, 10); // the browser runs in UTC
  const headers = { Authorization: `Bearer ${APP_TOKEN}` };
  for (const data of [
    { gym: "Granite Loft", duration_min: 90 },
    { gym: "Far Crag", outdoor: true, duration_min: 30 },
  ]) {
    const res = await request.post("/api/sessions", { headers, data: { date: today, type: "boulder", rpe: 5, ...data } });
    expect(res.ok()).toBeTruthy();
  }

  await page.goto("/#/history");
  await page.getByRole("radio", { name: "By gym" }).click();
  await expect(page.getByRole("heading", { name: "Weekly hours by gym" })).toBeVisible();
  const rows = page.getByRole("list", { name: "Time per gym or crag that week" }).getByRole("listitem");
  await expect(rows.filter({ hasText: "Granite Loft" })).toContainText("1h 30m");
  await expect(rows.filter({ hasText: "Far Crag (outdoor)" })).toContainText("30m");
  // Each bar says what it is made of, not only its total.
  await expect(page.getByRole("listitem", { name: /^Week of .*Granite Loft 1h 30m, Far Crag \(outdoor\) 30m$/ })).toBeVisible();
  // Two places, two colours, in both themes.
  const colour = (name: string) => rows.filter({ hasText: name }).locator(".swatch").evaluate((e) => getComputedStyle(e).backgroundColor);
  for (const scheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    expect(await colour("Granite Loft")).not.toBe(await colour("Far Crag"));
  }
});

test("shows the Load page and simulates a session and a week without saving them (#173)", async ({ page, request }) => {
  const auth = { Authorization: `Bearer ${APP_TOKEN}` };
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10); // the tests run in UTC
  // Made up: an hour of bouldering at effort 5 every other day for six weeks.
  for (let n = 1; n <= 41; n += 2) {
    const res = await request.post("/api/sessions", { headers: auth, data: { date: daysAgo(n), type: "boulder", duration_min: 60, rpe: 5 } });
    expect(res.ok()).toBeTruthy();
  }
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/") && r.method() !== "GET" && !r.url().includes("/api/profile")) writes.push(`${r.method()} ${r.url()}`);
  });

  await page.goto("/#/more");
  await page.getByRole("link", { name: /^Load/ }).click();
  await expect(page.getByRole("heading", { name: "Load", exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Training load" }).getByRole("listitem")).toHaveCount(8);
  await expect(page.getByRole("list", { name: "Drinks, total" })).toBeVisible();

  const result = page.getByRole("region", { name: "What-if result" });
  await expect(result).toContainText("Fast ramp"); // 90 min at effort 6 on top of three sessions this week
  // A long, very hard session today.
  const stepper = page.locator(".field", { has: page.getByText("Minutes", { exact: true }) });
  for (let i = 0; i < 10; i++) await stepper.getByRole("button", { name: "Increase" }).click();
  await page.getByRole("radio", { name: "10", exact: true }).click();
  await expect(result).toContainText("Hard ramp");

  await page.getByRole("radio", { name: "A week" }).click();
  await expect(result).toContainText("Add the sessions of a week");
  await page.getByRole("button", { name: "Add to week" }).click();
  await expect(page.getByRole("list", { name: "Sessions in the week" }).getByRole("listitem")).toHaveCount(1);
  await expect(result).toContainText("Hard ramp");
  await page.getByRole("button", { name: "Remove session 1" }).click();
  await expect(result).toContainText("Add the sessions of a week");

  expect(writes).toEqual([]);
  const history = await request.get(`/api/history?from=${daysAgo(60)}&to=${daysAgo(0)}&only=sessions`, { headers: auth });
  expect((await history.json()).sessions).toHaveLength(21);
});
