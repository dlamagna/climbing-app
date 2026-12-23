// A user of the shared database and their role (#210). One owner (user 1), everyone else a member.
// Call sites still use isOwnerInstance (worker/instance.ts) until requests carry a user (per-user tokens).
export interface User {
  id: number;
  isOwner: boolean;
  active: boolean;
}

interface UserRow {
  id: number;
  is_owner: number;
  active: number;
}

export const isOwnerUser = (user: Pick<User, "isOwner"> | null | undefined): boolean => !!user && user.isOwner;

export async function getUser(db: D1Database, id: number): Promise<User | null> {
  const row = await db.prepare("SELECT id, is_owner, active FROM users WHERE id = ?").bind(id).first<UserRow>();
  return row ? { id: row.id, isOwner: row.is_owner === 1, active: row.active === 1 } : null;
}
