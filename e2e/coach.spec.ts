import { APP_TOKEN, MEMBER_APP_TOKEN } from "./env.mjs";
import { expect, test } from "./fixtures";

// The setup steps of the Coach tab (#237): the owner gets the "Add a coach" button, a member, whose URL the app
// can't show, gets the steps to add the connector by hand.
const switchCoachOn = (token: string) => ({ headers: { Authorization: `Bearer ${token}` }, data: { enabled: true } });

test("#237 the owner is told to tap Add a coach, and has the button", async ({ page, request }) => {
  expect((await request.put("/api/coach/enabled", switchCoachOn(APP_TOKEN))).ok()).toBeTruthy();
  // The tests share one database, and once any of them uses the connector the steps are gone. Keep them.
  await page.route("**/api/coach/connector", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), used: false } });
  });
  await page.goto("/#/coach");
  await expect(page.getByRole("listitem").filter({ hasText: "Tap Add a coach" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add a coach" })).toBeVisible();
  await expect(page.getByText("Add custom connector", { exact: false })).toContainText("If the dialog doesn't open");
});

test("#237 a member is told to add the connector by hand", async ({ page, request }) => {
  expect((await request.put("/api/coach/enabled", switchCoachOn(MEMBER_APP_TOKEN))).ok()).toBeTruthy();
  // Runs after the fixture's sign-in as the owner, so this token wins.
  await page.addInitScript((token) => localStorage.setItem("climb.token", JSON.stringify(token)), MEMBER_APP_TOKEN);
  await page.goto("/#/coach");
  const steps = page.getByRole("listitem");
  await expect(steps.filter({ hasText: "Add custom connector" })).toBeVisible();
  await expect(steps.filter({ hasText: "the connector URL the app's owner sent you" })).toContainText('"Climb Log"');
  await expect(page.getByText("Tap Add a coach")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Add a coach" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy the connector URL" })).toHaveCount(0);
});
