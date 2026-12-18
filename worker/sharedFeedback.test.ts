// Shared feedback (#146): the owner's database holds every instance's feedback, reached through a service
// binding. Real SQL on an in-memory SQLite with every migration. Made-up data only.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

import { changesSince, countWaitingFeedback, deleteFeedback, editFeedback, listFeedback, resolveFeedback, reviewFeedback, startReview } from "./coach";
import { BadRequest, NotFound } from "./errors";
import { FeedbackBridge } from "./feedbackBridge";
import {
  BRIDGE_OPERATIONS,
  type FeedbackSource,
  bridgeAdd,
  bridgeEdit,
  bridgeList,
  bridgeRemove,
  feedbackService,
  ownerRows,
  parseSource,
  unwrap,
} from "./sharedFeedback";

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

const MIGRATIONS = join(import.meta.dirname, "..", "migrations");
let sqlite: DatabaseSync;
let db: D1Database;
const U2: FeedbackSource = { instance: "u2", name: "User 2" };
const U3: FeedbackSource = { instance: "u3", name: "User 3" };

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  db = d1(sqlite);
});
const rows = (sql: string, ...p: Value[]) => sqlite.prepare(sql).all(...p) as Record<string, unknown>[];
const status = (id: number) => (rows("SELECT status FROM app_feedback WHERE id = ?", id)[0] as { status: string }).status;
const ownerItem = (text: string, st = "new") =>
  sqlite.prepare("INSERT INTO app_feedback (text, status, reply) VALUES (?, ?, 'Thanks')").run(text, st).lastInsertRowid as number;

describe("#146 adding", () => {
  it("#146 stores another instance's item as waiting for approval, with its source from configuration", async () => {
    const { id } = await bridgeAdd(db, U2, { text: "Add a dark mode", priority: "P2" }, "k1");
    expect(rows("SELECT status, source_instance, source_name, priority, client_id FROM app_feedback WHERE id = ?", id)).toEqual([
      { status: "waiting_approval", source_instance: "u2", source_name: "User 2", priority: "P2", client_id: "u2:k1" },
    ]);
  });

  it("#146 a body can't set the source, status or reply", async () => {
    const { id } = await bridgeAdd(db, U2, { text: "x", source_instance: "u9", status: "approved", reply: "hi", source_name: "Owner" }, null);
    expect(rows("SELECT status, source_instance, source_name, reply FROM app_feedback WHERE id = ?", id)).toEqual([
      { status: "waiting_approval", source_instance: "u2", source_name: "User 2", reply: null },
    ]);
  });

  it("#146 a replayed send returns the first row, and instances' keys don't collide", async () => {
    const a = await bridgeAdd(db, U2, { text: "one" }, "same");
    expect(await bridgeAdd(db, U2, { text: "one" }, "same")).toEqual(a);
    const b = await bridgeAdd(db, U3, { text: "two" }, "same");
    expect(b.id).not.toBe(a.id);
    expect(rows("SELECT id FROM app_feedback")).toHaveLength(2);
  });

  it("#146 validates the text, priority and key", async () => {
    await expect(bridgeAdd(db, U2, { text: "  " }, null)).rejects.toBeInstanceOf(BadRequest);
    await expect(bridgeAdd(db, U2, { text: "x", priority: "P9" }, null)).rejects.toBeInstanceOf(BadRequest);
    await expect(bridgeAdd(db, U2, { text: "x" }, "k".repeat(101))).rejects.toBeInstanceOf(BadRequest);
  });
});

describe("#146 what an instance sees", () => {
  it("#146 sees the owner's items with priority, status and reply, its own, and others' approved ones only", async () => {
    const owner = ownerItem("Louder timer beeps", "filed");
    const mine = (await bridgeAdd(db, U2, { text: "My idea" }, "a")).id;
    const theirs = (await bridgeAdd(db, U3, { text: "Their idea" }, "b")).id;
    const approved = (await bridgeAdd(db, U3, { text: "Their approved idea" }, "c")).id;
    sqlite.prepare("UPDATE app_feedback SET status = 'approved' WHERE id = ?").run(approved);

    const list = await bridgeList(db, U2);
    expect(list.map((r) => r.id).sort()).toEqual([owner, mine, approved].sort());
    expect(list.find((r) => r.id === theirs)).toBeUndefined();
    expect(list.find((r) => r.id === owner)).toMatchObject({ text: "Louder timer beeps", status: "filed", reply: "Thanks", own: false, can_edit: false, can_delete: false });
    expect(list.find((r) => r.id === mine)).toMatchObject({ own: true, can_edit: true, can_delete: true });
    expect(list.find((r) => r.id === approved)).toMatchObject({ source_name: "User 3", own: false, can_edit: false });
  });

  it("#146 never returns the client key", async () => {
    await bridgeAdd(db, U2, { text: "x" }, "secret-key");
    expect(JSON.stringify(await bridgeList(db, U2))).not.toContain("secret-key");
  });
});

describe("#146 changing items", () => {
  it("#146 edits and deletes only its own items while they wait", async () => {
    const mine = (await bridgeAdd(db, U2, { text: "old" }, "a")).id;
    const theirs = (await bridgeAdd(db, U3, { text: "theirs" }, "b")).id;
    const owner = ownerItem("owner's");

    await bridgeEdit(db, U2, mine, { text: "new", priority: "P1" });
    expect(rows("SELECT text, priority FROM app_feedback WHERE id = ?", mine)).toEqual([{ text: "new", priority: "P1" }]);
    for (const id of [theirs, owner]) {
      await expect(bridgeEdit(db, U2, id, { text: "hijack" })).rejects.toBeInstanceOf(NotFound);
      await expect(bridgeRemove(db, U2, id)).rejects.toBeInstanceOf(NotFound);
    }
    expect(rows("SELECT text FROM app_feedback WHERE id IN (?, ?) ORDER BY id", theirs, owner)).toEqual([{ text: "theirs" }, { text: "owner's" }]);

    await bridgeRemove(db, U2, mine);
    expect(rows("SELECT id FROM app_feedback WHERE id = ?", mine)).toEqual([]);
  });

  it("#146 once approved, the item is the record: no edit, no delete", async () => {
    const { id } = await bridgeAdd(db, U2, { text: "x" }, "a");
    sqlite.prepare("UPDATE app_feedback SET status = 'approved' WHERE id = ?").run(id);
    await expect(bridgeEdit(db, U2, id, { text: "y" })).rejects.toBeInstanceOf(BadRequest);
    await expect(bridgeRemove(db, U2, id)).rejects.toBeInstanceOf(BadRequest);
    expect(status(id)).toBe("approved");
  });

  it("#146 rejects an id that isn't an integer", async () => {
    await expect(bridgeRemove(db, U2, "1 OR 1=1")).rejects.toBeInstanceOf(BadRequest);
  });
});

describe("#146 the owner's side", () => {
  it("#146 the review ignores items waiting for approval, and can't resolve them", async () => {
    const { id } = await bridgeAdd(db, U2, { text: "Waiting item" }, "a");
    const own = ownerItem("Owner item");
    const changes = await changesSince(db, null, "2026-05-10");
    expect(changes.new_feedback.map((f) => f.id)).toEqual([own]);
    await expect(resolveFeedback(db, id, { status: "declined", issue_number: null, issue_url: null, reply: null })).rejects.toBeInstanceOf(NotFound);
    expect(status(id)).toBe("waiting_approval");
  });

  it("#146 the owner's list shows every item (waiting first), and the owner can't edit or delete another instance's", async () => {
    const { id } = await bridgeAdd(db, U2, { text: "Waiting item" }, "a");
    const approved = (await bridgeAdd(db, U2, { text: "Approved item" }, "b")).id;
    sqlite.prepare("UPDATE app_feedback SET status = 'approved' WHERE id = ?").run(approved);
    const own = ownerItem("Owner item");
    const list = ownerRows(await listFeedback(db));
    expect(list.map((r) => r.id).sort()).toEqual([own, approved, id].sort());
    expect(list[0].id).toBe(id);
    expect(list.find((r) => r.id === approved)).toMatchObject({ source_name: "User 2", can_edit: false, can_delete: false, can_review: true });
    expect(list.find((r) => r.id === id)).toMatchObject({ can_review: true });
    expect(list.find((r) => r.id === own)).toMatchObject({ can_review: false });
    expect(list.find((r) => r.id === own)).toMatchObject({ can_edit: true, can_delete: true });
    await expect(editFeedback(db, id, { text: "x" })).rejects.toBeInstanceOf(BadRequest);
    await expect(deleteFeedback(db, approved)).rejects.toBeInstanceOf(NotFound);
  });
});

describe("#146 the binding", () => {
  it("#146 exposes only the feedback operations", () => {
    // Everything an instance can call on the owner's Worker. A new method fails here: it must be a feedback operation.
    const methods = Object.getOwnPropertyNames(FeedbackBridge.prototype).filter((n) => n !== "constructor");
    expect(methods.sort()).toEqual([...BRIDGE_OPERATIONS].sort());
  });

  it("#146 reaches no other table: every statement it runs touches app_feedback only", async () => {
    sqlite.prepare("INSERT INTO profile (key, value) VALUES ('goal', 'private')").run();
    const seen: string[] = [];
    const spy = { prepare: (sql: string) => (seen.push(sql), d1(sqlite).prepare(sql)) } as unknown as D1Database;
    const env = { DB: spy };
    const bridge = new FeedbackBridge({ props: { instance: "u2", name: "User 2" } } as never, env as never);
    const added = unwrap(await bridge.add({ text: "x" }, "k"));
    unwrap(await bridge.list());
    unwrap(await bridge.edit(added.id, { text: "y" }));
    unwrap(await bridge.remove(added.id));
    expect(seen.length).toBeGreaterThan(0);
    for (const sql of seen) {
      const tables = [...sql.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+([a-z_]+)/gi)].map((m) => m[1]);
      expect(tables.length).toBeGreaterThan(0);
      expect(new Set(tables)).toEqual(new Set(["app_feedback"]));
    }
  });

  it("#146 takes the instance from the binding's props, and refuses a binding without them", async () => {
    expect(parseSource({ instance: "u4", name: " User 4 " })).toEqual({ instance: "u4", name: "User 4" });
    for (const bad of [undefined, {}, { instance: "owner", name: "x" }, { instance: "u2" }, { instance: "u2", name: "" }]) {
      expect(() => parseSource(bad)).toThrow(BadRequest);
    }
    const bridge = new FeedbackBridge({ props: {} } as never, { DB: db } as never);
    expect(await bridge.list()).toMatchObject({ ok: false, status: 400 });
    expect(rows("SELECT id FROM app_feedback")).toEqual([]);
  });

  it("#146 turns the owner's validation errors into results the instance rethrows", async () => {
    const bridge = new FeedbackBridge({ props: { instance: "u2", name: "User 2" } } as never, { DB: db } as never);
    const bad = await bridge.add({ text: "" }, null);
    expect(bad.ok).toBe(false);
    expect(() => unwrap(bad)).toThrow(BadRequest);
    const gone = await bridge.remove(999);
    expect(() => unwrap(gone)).toThrow(NotFound);
  });

  it("#146 an instance without the binding says so instead of failing", () => {
    expect(() => feedbackService({})).toThrow(BadRequest);
  });
});

describe("#147 owner approval", () => {
  const add = async (text: string, src = U2) => (await bridgeAdd(db, src, { text }, text)).id;
  const resolution = { status: "declined" as const, issue_number: null, issue_url: null, reply: null };

  it("#147 approve moves a waiting item to the review, and keeps or changes the priority", async () => {
    const a = (await bridgeAdd(db, U2, { text: "Idea A", priority: "P2" }, "a")).id;
    const b = await add("Idea B");
    expect(await countWaitingFeedback(db)).toBe(2);
    await reviewFeedback(db, a, { decision: "approve", text: "Idea A" });
    await reviewFeedback(db, b, { decision: "approve", text: "Idea B", priority: "P1" });
    expect(rows("SELECT id, status, priority FROM app_feedback ORDER BY id")).toEqual([
      { id: a, status: "approved", priority: "P2" },
      { id: b, status: "approved", priority: "P1" },
    ]);
    expect(await countWaitingFeedback(db)).toBe(0);
    expect((await changesSince(db, null, "2026-05-10")).new_feedback.map((f) => f.id)).toEqual([a, b]);
  });

  it("#147 the priority can be changed on an approved item, not on a waiting, handled or rejected one", async () => {
    const w = await add("Waiting");
    await expect(reviewFeedback(db, w, { decision: "priority", priority: "P0" })).rejects.toBeInstanceOf(BadRequest);
    await reviewFeedback(db, w, { decision: "approve", text: "Waiting" });
    await reviewFeedback(db, w, { decision: "priority", priority: "P0" });
    expect(rows("SELECT priority, status FROM app_feedback WHERE id = ?", w)).toEqual([{ priority: "P0", status: "approved" }]);
    await resolveFeedback(db, w, resolution);
    await expect(reviewFeedback(db, w, { decision: "priority", priority: "P1" })).rejects.toBeInstanceOf(BadRequest);
    const r = await add("Rejected one");
    await reviewFeedback(db, r, { decision: "reject" });
    await expect(reviewFeedback(db, r, { decision: "priority", priority: "P1" })).rejects.toBeInstanceOf(BadRequest);
    await expect(reviewFeedback(db, r, { decision: "approve", text: "Rejected one" })).rejects.toBeInstanceOf(BadRequest);
  });

  it("#147 approval is tied to the text the owner read: an edit between list and approve is refused", async () => {
    const id = (await bridgeAdd(db, U2, { text: "Original text", priority: "P2" }, "k")).id;
    const shown = (await listFeedback(db)).find((r) => r.id === id)!.text;
    await bridgeEdit(db, U2, id, { text: "Changed after the owner looked", priority: "P0" });
    await expect(reviewFeedback(db, id, { decision: "approve", text: shown, priority: "P1" })).rejects.toThrow(/changed/);
    expect(rows("SELECT status, text FROM app_feedback WHERE id = ?", id)).toEqual([{ status: "waiting_approval", text: "Changed after the owner looked" }]);
    expect((await changesSince(db, null, "2026-05-10")).new_feedback).toEqual([]);
    await reviewFeedback(db, id, { decision: "approve", text: "Changed after the owner looked", priority: "P1" });
    expect(rows("SELECT status, priority FROM app_feedback WHERE id = ?", id)).toEqual([{ status: "approved", priority: "P1" }]);
    await expect(reviewFeedback(db, id, { decision: "approve" })).rejects.toBeInstanceOf(BadRequest); // text is required
  });

  it("#147 the owner can delete a rejected item, but not a waiting or approved one", async () => {
    const rj = await add("Rejected");
    const wt = await add("Waiting");
    const ap = await add("Approved");
    await reviewFeedback(db, rj, { decision: "reject" });
    await reviewFeedback(db, ap, { decision: "approve", text: "Approved" });
    const list = ownerRows(await listFeedback(db));
    expect(list.find((r) => r.id === rj)).toMatchObject({ can_delete: true });
    expect(list.find((r) => r.id === wt)).toMatchObject({ can_delete: false });
    await deleteFeedback(db, rj);
    expect(rows("SELECT id FROM app_feedback WHERE id = ?", rj)).toEqual([]);
    await expect(deleteFeedback(db, wt)).rejects.toBeInstanceOf(NotFound);
    await expect(deleteFeedback(db, ap)).rejects.toBeInstanceOf(NotFound);
  });

  it("#147 rejected and waiting items never reach a review, triage or resolve_feedback", async () => {
    const waiting = await add("Waiting text");
    const rejected = await add("Rejected text");
    await reviewFeedback(db, rejected, { decision: "reject" });
    const own = ownerItem("Owner text");
    const review = await startReview(db, "2026-05-10");
    const json = JSON.stringify(review);
    expect(review.changes.new_feedback.map((f) => f.id)).toEqual([own]);
    expect(json).not.toContain("Waiting text");
    expect(json).not.toContain("Rejected text");
    for (const id of [waiting, rejected]) {
      await expect(resolveFeedback(db, id, resolution)).rejects.toBeInstanceOf(NotFound);
    }
    expect(status(waiting)).toBe("waiting_approval");
    expect(status(rejected)).toBe("rejected");
  });

  it("#147 what the review sees of an approved item carries no sender", async () => {
    await reviewFeedback(db, await add("Approved text"), { decision: "approve", text: "Approved text" });
    const { new_feedback } = await changesSince(db, null, "2026-05-10");
    expect(Object.keys(new_feedback[0]).sort()).toEqual(["created_at", "id", "priority", "text"]);
    const json = JSON.stringify(await startReview(db, "2026-05-10"));
    expect(json).not.toContain("User 2");
    expect(json).not.toContain("u2");
  });

  it("#147 the owner's own items need no approval and can't be reviewed", async () => {
    const own = ownerItem("Own");
    expect((await changesSince(db, null, "2026-05-10")).new_feedback.map((f) => f.id)).toEqual([own]);
    expect(await countWaitingFeedback(db)).toBe(0);
    await expect(reviewFeedback(db, own, { decision: "reject" })).rejects.toBeInstanceOf(BadRequest);
  });

  it("#147 validates the decision, the id and the priority", async () => {
    const id = await add("x");
    await expect(reviewFeedback(db, id, { decision: "maybe" })).rejects.toBeInstanceOf(BadRequest);
    await expect(reviewFeedback(db, id, { decision: "priority" })).rejects.toBeInstanceOf(BadRequest);
    await expect(reviewFeedback(db, id, { decision: "approve", text: "x", priority: "P9" })).rejects.toBeInstanceOf(BadRequest);
    await expect(reviewFeedback(db, "1", { decision: "approve" })).rejects.toBeInstanceOf(BadRequest);
    await expect(reviewFeedback(db, 9999, { decision: "approve", text: "x" })).rejects.toBeInstanceOf(NotFound);
    expect(status(id)).toBe("waiting_approval");
  });

  it("#147 the sender sees waiting, approved and rejected, and can edit only while waiting", async () => {
    const w = await add("W");
    const ap = await add("A");
    const rj = await add("R");
    await reviewFeedback(db, ap, { decision: "approve", text: "A" });
    await reviewFeedback(db, rj, { decision: "reject" });
    const list = await bridgeList(db, U2);
    expect(list.map((r) => [r.id, r.status, r.can_edit, r.can_delete, r.can_review])).toEqual([
      [rj, "rejected", false, false, false],
      [ap, "approved", false, false, false],
      [w, "waiting_approval", true, true, false],
    ]);
    for (const id of [ap, rj]) {
      await expect(bridgeEdit(db, U2, id, { text: "changed" })).rejects.toBeInstanceOf(BadRequest);
      await expect(bridgeRemove(db, U2, id)).rejects.toBeInstanceOf(BadRequest);
    }
  });

  it("#147 other instances never see a rejected item", async () => {
    const rj = await add("R");
    await reviewFeedback(db, rj, { decision: "reject" });
    expect((await bridgeList(db, U3)).map((r) => r.id)).toEqual([]);
  });
});
