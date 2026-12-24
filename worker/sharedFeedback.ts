// Shared app feedback (#146). The owner's database holds the feedback of every instance. An added instance
// reaches it through a Cloudflare service binding (FEEDBACK) to the owner's Worker, which exposes only the
// four operations below (worker/feedbackBridge.ts); nothing else of the owner's database is reachable.
// Which instance an item comes from is part of the binding's configuration (props), never sent by the app.
import type { ScopedDb } from "./scoped";
import { BadRequest, NotFound } from "./errors";
import { FEEDBACK_COLUMNS, type FeedbackRow, parseFeedback, parseFeedbackPriority } from "./coach";

export const WAITING_APPROVAL = "waiting_approval"; // items from other instances, until the owner approves it in the app (#147)

// What the binding's configuration says about the calling instance.
export interface FeedbackSource {
  instance: string; // "u2"
  name: string; // shown next to its items
}

// What the app may do with a row is decided here, so the app needs no rules of its own.
export type SharedFeedbackRow = FeedbackRow & { own: boolean; can_edit: boolean; can_delete: boolean; can_review: boolean };

export type BridgeResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404; message: string };

// The whole surface of the binding.
export interface FeedbackService {
  list(): Promise<BridgeResult<SharedFeedbackRow[]>>;
  add(body: unknown, key: string | null): Promise<BridgeResult<{ id: number }>>;
  edit(id: number, body: unknown): Promise<BridgeResult<null>>;
  remove(id: number): Promise<BridgeResult<null>>;
}
export const BRIDGE_OPERATIONS = ["list", "add", "edit", "remove"] as const;

const MAX_KEY = 100;
// Items one sender (a member or an added instance) can have waiting for approval (#187). The owner's list shows
// every waiting item first, so without a cap one sender could flood it.
export const MAX_WAITING = 10;

export function parseSource(props: unknown): FeedbackSource {
  const p = (props ?? {}) as Record<string, unknown>;
  if (typeof p.instance !== "string" || !/^u[0-9]+$/.test(p.instance)) throw new BadRequest("The feedback binding has no valid instance id");
  if (typeof p.name !== "string" || !p.name.trim() || p.name.length > 60) throw new BadRequest("The feedback binding has no valid display name");
  return { instance: p.instance, name: p.name.trim() };
}

const idOf = (id: unknown): number => {
  if (!Number.isInteger(id)) throw new BadRequest("id is required (integer)");
  return id as number;
};

// The owner's items, this instance's own, and other instances' approved ones; newest first. ownOnly: a member.
export async function bridgeList(db: ScopedDb, src: FeedbackSource, ownOnly = false): Promise<SharedFeedbackRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${FEEDBACK_COLUMNS} FROM app_feedback
       WHERE source_instance = ?${ownOnly ? "" : " OR source_instance IS NULL OR status = 'approved'"} ORDER BY id DESC LIMIT 50`,
    )
    .bind(src.instance)
    .all<FeedbackRow>();
  return results.map((r) => {
    const own = r.source_instance === src.instance;
    const open = own && r.status === WAITING_APPROVAL;
    return { ...r, own, can_edit: open, can_delete: open, can_review: false };
  });
}

// The owner's own app: it edits its items until the review has handled them, and deletes any of them.
export const ownerRows = (rows: FeedbackRow[]): SharedFeedbackRow[] =>
  rows.map((r) => {
    const own = r.source_instance === null;
    // can_review (#147): another instance's item, waiting or approved and not yet handled by the review.
    const review = !own && (r.status === WAITING_APPROVAL || r.status === "approved");
    // The owner can also delete a rejected item, so its text doesn't stay in the database.
    return { ...r, own, can_edit: own && r.status === "new", can_delete: own || r.status === "rejected", can_review: review };
  });

// Stored as waiting for approval. The client key (an offline replay returns the first row) is namespaced by
// instance so two instances can't collide.
export async function bridgeAdd(db: ScopedDb, src: FeedbackSource, body: unknown, key: string | null): Promise<{ id: number }> {
  const text = parseFeedback(body);
  const priority = parseFeedbackPriority(body);
  if (key !== null && (typeof key !== "string" || key.length > MAX_KEY)) throw new BadRequest("Invalid idempotency key");
  const clientId = `${src.instance}:${key ?? crypto.randomUUID()}`;
  // Counted in the insert itself, so two requests at once cannot both take the last place.
  const row = await db
    .prepare(
      `INSERT INTO app_feedback (text, priority, client_id, status, source_instance, source_name)
       SELECT ?, ?, ?, '${WAITING_APPROVAL}', ?, ?
       WHERE (SELECT COUNT(*) FROM app_feedback WHERE source_instance = ? AND status = '${WAITING_APPROVAL}') < ${MAX_WAITING}
       ON CONFLICT (user_id, client_id) DO NOTHING RETURNING id`,
    )
    .bind(text, priority, clientId, src.instance, src.name, src.instance)
    .first<{ id: number }>();
  if (row) return { id: row.id };
  // A replay of something already stored, or the cap.
  const first = await db.prepare("SELECT id FROM app_feedback WHERE client_id = ?").bind(clientId).first<{ id: number }>();
  if (first) return first;
  throw new BadRequest(`You have ${MAX_WAITING} feedback items waiting for approval. Delete one, or wait until they have been reviewed.`);
}

/** Every item a member sent, all columns, for their export: it is stored in the owner's rows (#187). */
export async function memberFeedbackRows(owner: ScopedDb, userId: number): Promise<Record<string, unknown>[]> {
  const { results } = await owner
    .prepare("SELECT * FROM app_feedback WHERE source_instance = ? ORDER BY id")
    .bind(memberSource(userId).instance)
    .all();
  return results;
}

// An instance edits or deletes only its own items, and only while they wait for approval.
export async function bridgeEdit(db: ScopedDb, src: FeedbackSource, id: unknown, body: unknown): Promise<void> {
  const n = idOf(id);
  const text = parseFeedback(body);
  const hasPriority = typeof body === "object" && body !== null && "priority" in body;
  const guard = `WHERE id = ? AND source_instance = ? AND status = '${WAITING_APPROVAL}' RETURNING id`;
  const row = hasPriority
    ? await db.prepare(`UPDATE app_feedback SET text = ?, priority = ? ${guard}`).bind(text, parseFeedbackPriority(body), n, src.instance).first()
    : await db.prepare(`UPDATE app_feedback SET text = ? ${guard}`).bind(text, n, src.instance).first();
  if (row) return;
  if (await db.prepare("SELECT id FROM app_feedback WHERE id = ? AND source_instance = ?").bind(n, src.instance).first())
    throw new BadRequest("Only feedback waiting for approval can be edited");
  throw new NotFound(`Feedback ${n} not found`);
}

export async function bridgeRemove(db: ScopedDb, src: FeedbackSource, id: unknown): Promise<void> {
  const n = idOf(id);
  const row = await db
    .prepare(`DELETE FROM app_feedback WHERE id = ? AND source_instance = ? AND status = '${WAITING_APPROVAL}' RETURNING id`)
    .bind(n, src.instance)
    .first();
  if (row) return;
  if (await db.prepare("SELECT id FROM app_feedback WHERE id = ? AND source_instance = ?").bind(n, src.instance).first())
    throw new BadRequest("Only feedback waiting for approval can be deleted");
  throw new NotFound(`Feedback ${n} not found`);
}

// A member of the shared database (#210) is treated like an added instance: their items are kept in the owner's
// rows, waiting for approval. Unlike an instance, a member is shown only their own.
export const memberSource = (userId: number): FeedbackSource => ({ instance: `user:${userId}`, name: `Member ${userId}` });

export function memberFeedback(owner: ScopedDb, userId: number): FeedbackService {
  const src = memberSource(userId);
  return {
    list: () => guarded(() => bridgeList(owner, src, true)),
    add: (body, key) => guarded(() => bridgeAdd(owner, src, body, key)),
    edit: (id, body) => guarded(async () => (await bridgeEdit(owner, src, id, body), null)),
    remove: (id) => guarded(async () => (await bridgeRemove(owner, src, id), null)),
  };
}

// Errors don't keep their class across the binding, so the bridge answers with a result.
export async function guarded<T>(fn: () => Promise<T>): Promise<BridgeResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (e instanceof BadRequest) return { ok: false, status: e.status, message: e.message };
    throw e;
  }
}

// The instance's side: the result of a call, or the error the app's API answers with.
export function unwrap<T>(r: BridgeResult<T>): T {
  if (r.ok) return r.value;
  throw r.status === 404 ? new NotFound(r.message) : new BadRequest(r.message);
}

export function feedbackService(env: { FEEDBACK?: FeedbackService }): FeedbackService {
  if (!env.FEEDBACK) throw new BadRequest("Feedback isn't connected to the owner's app on this copy");
  return env.FEEDBACK;
}
