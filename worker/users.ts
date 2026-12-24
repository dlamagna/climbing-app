// A user of the shared database and their role (#210). One owner (user 1), everyone else a member.
// Requests are signed in by token (requestDb.ts), which looks the user up here.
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

const toUser = (row: UserRow): User => ({ id: row.id, isOwner: row.is_owner === 1, active: row.active === 1 });

export const isOwnerUser = (user: Pick<User, "isOwner"> | null | undefined): boolean => !!user && user.isOwner;

export async function getUser(db: D1Database, id: number): Promise<User | null> {
  const row = await db.prepare("SELECT id, is_owner, active FROM users WHERE id = ?").bind(id).first<UserRow>();
  return row ? toUser(row) : null;
}

/** Which of the two tokens a request came with: the app's, or the Claude connector's. */
export type TokenKind = "app" | "mcp";
const HASH_COLUMN: Record<TokenKind, string> = { app: "token_hash", mcp: "mcp_token_hash" };

// By the hash, never the token: what a lookup's timing could reveal is part of a digest, which does not help
// guess a random token. A hash held by two users identifies neither.
export async function userByTokenHash(db: D1Database, kind: TokenKind, hash: string): Promise<User | null> {
  const { results } = await db
    .prepare(`SELECT id, is_owner, active FROM users WHERE ${HASH_COLUMN[kind]} = ? LIMIT 2`)
    .bind(hash)
    .all<UserRow>();
  return results.length === 1 ? toUser(results[0]) : null;
}
