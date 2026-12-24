// #187: what the #185 review asked for before members are added: a cap on feedback waiting for approval, the
// owner's items staying listed, and a member's export holding their feedback. Real routes. Made-up data only.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MAX_WAITING } from "./sharedFeedback";
import { COLUMN_DOCS } from "./schema-docs";
import { addUser, polyfillTimingSafeEqual, testApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);
afterEach(() => vi.unstubAllGlobals());

describe("#187 member feedback", () => {
  it("#187 caps what a member can have waiting for approval; a replay and others are not affected", async () => {
    const t = testApp();
    const a = addUser(t.sqlite, 2);
    const b = addUser(t.sqlite, 3);
    for (let i = 0; i < MAX_WAITING; i++) {
      expect((await t.send("POST", "/api/feedback", { token: a.app, body: { text: `idea ${i}` }, key: `k${i}` })).status).toBe(200);
    }
    const over = await t.send("POST", "/api/feedback", { token: a.app, body: { text: "one more" } });
    expect(over.status).toBe(400);
    expect(over.body.error).toMatch(/waiting/i);
    expect((await t.send("POST", "/api/feedback", { token: a.app, body: { text: "idea 0" }, key: "k0" })).status).toBe(200);
    expect((await t.send("POST", "/api/feedback", { token: b.app, body: { text: "mine" } })).status).toBe(200);
    expect((await t.send("POST", "/api/feedback", { body: { text: "the owner's" } })).status).toBe(200);
    expect(t.count("app_feedback")).toBe(MAX_WAITING + 2);
    // once one is reviewed there is room again
    t.sqlite.exec("UPDATE app_feedback SET status = 'rejected' WHERE text = 'idea 1'");
    expect((await t.send("POST", "/api/feedback", { token: a.app, body: { text: "one more" } })).status).toBe(200);
  });

  it("#187 waiting items never push the owner's own out of their list", async () => {
    const t = testApp();
    await t.send("POST", "/api/feedback", { body: { text: "the owner's" } });
    for (let u = 2; u < 10; u++) {
      const m = addUser(t.sqlite, u);
      for (let i = 0; i < MAX_WAITING; i++) await t.send("POST", "/api/feedback", { token: m.app, body: { text: `${u}-${i}` } });
    }
    const list = (await t.send("GET", "/api/feedback")).body as { text: string }[];
    expect(list.map((r) => r.text)).toContain("the owner's");
    expect(list).toHaveLength(8 * MAX_WAITING + 1);
  });

  it("#187 a member's export holds their own feedback and nobody else's", async () => {
    const t = testApp();
    const a = addUser(t.sqlite, 2);
    const b = addUser(t.sqlite, 3);
    await t.send("POST", "/api/feedback", { token: a.app, body: { text: "from a" } });
    await t.send("POST", "/api/feedback", { token: b.app, body: { text: "from b" } });
    await t.send("POST", "/api/feedback", { body: { text: "from the owner" } });
    const json = (await t.send("GET", "/api/export", { token: a.app })).body;
    expect(json.tables.app_feedback.map((r: { text: string }) => r.text)).toEqual(["from a"]);
    const csv = (await t.send("GET", "/api/export?format=csv&table=app_feedback", { token: a.app })).body as string;
    expect(csv).toContain("from a");
    expect(csv).not.toContain("from b");
    expect(csv).not.toContain("from the owner");
  });

  it("#187 get_schema's docs name the user:N source", () => {
    expect(COLUMN_DOCS.app_feedback.source_instance).toContain("user:");
  });
});
