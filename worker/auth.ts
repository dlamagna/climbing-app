// Bearer-token checks for the REST API and the MCP server: the APP_TOKEN / MCP_TOKEN secrets (user 1) and the
// per-user tokens, of which only the SHA-256 is stored (users.token_hash, users.mcp_token_hash, #185).

const encoder = new TextEncoder();

// The values in .dev.vars.example start with this. A copy deployed with the example values left in place
// (easy to do from the Deploy to Cloudflare form) must not be usable by anyone who has read the example.
export const PLACEHOLDER_PREFIX = "replace-me";

export const isPlaceholder = (token: string): boolean => token.startsWith(PLACEHOLDER_PREFIX);

// What is stored for a user's token. They are long random values, so one SHA-256 is enough: no salt or slow hash.
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Fails closed: an unset secret, or one still holding the example placeholder, rejects everything.
export function tokenMatches(given: string | undefined, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  if (isPlaceholder(expected)) return false;
  const a = encoder.encode(given);
  const b = encoder.encode(expected);
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}
