// `query` runs on a private copy holding only the requesting user's rows (#229): two users through /mcp, with the
// bypasses the spike found (#213). Made-up data only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_TOKEN, addUser, polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const OWNER = "alpha";
const MEMBER = "bravo";
let t: TestApp;
let tokenB: string;

// The same kind of rows for both users, every text marked with whose it is.
function seed(mark: string, user: number) {
  t.sqlite.exec(`
    INSERT INTO profile (key, value, user_id) VALUES ('goal', '${mark} goal', ${user}), ('coach_enabled', 'on', ${user});
    INSERT INTO sessions (date, type, duration_min, rpe, notes, user_id) VALUES ('2031-03-10', 'boulder', 60, 5, '${mark} session', ${user});
    INSERT INTO checkins (date, note, user_id) VALUES ('2031-03-10', '${mark} checkin', ${user});
    INSERT INTO injuries (body_part, started_on, user_id) VALUES ('${mark} part', '2031-03-01', ${user});
    INSERT INTO app_feedback (text, user_id) VALUES ('${mark} feedback', ${user});
    INSERT INTO _routine_secrets (routine, url, token, user_id) VALUES ('review', 'https://example.invalid/${mark}', '${mark} secret', ${user});
  `);
}

beforeEach(() => {
  t = testApp();
  tokenB = addUser(t.sqlite, 2).mcp;
  seed(OWNER, 1);
  seed(MEMBER, 2);
});

const USERS = () => [
  { name: "owner", token: MCP_TOKEN, mine: OWNER, other: MEMBER },
  { name: "member", token: tokenB, mine: MEMBER, other: OWNER },
];

const rpc = async (token: string, method: string, params?: unknown) =>
  (await t.send("POST", "/mcp", { token, body: { jsonrpc: "2.0", id: 1, method, params } })).body;
async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const body = await rpc(token, "tools/call", { name, arguments: args });
  return { isError: !body.result || body.result.isError === true, text: (body.result?.content[0].text ?? body.error?.message) as string };
}
const query = (token: string, sql: string) => call(token, "query", { sql });

describe("#229 query holds only the requesting user's rows", () => {
  it("#229 every user is listed query and get_schema and told about them", async () => {
    for (const user of USERS()) {
      const names = (await rpc(user.token, "tools/list")).result.tools.map((x: { name: string }) => x.name);
      expect(names, user.name).toEqual(expect.arrayContaining(["query", "get_schema", "get_report"]));
      const { instructions } = (await rpc(user.token, "initialize", { protocolVersion: "2025-03-26" })).result;
      expect(instructions, user.name).toMatch(/\bquery\b.*get_schema/s);
    }
  });

  const TABLES = ["sessions", "checkins", "injuries", "profile"];
  const SPELLINGS = (name: string) => [
    name,
    name.toUpperCase(),
    `main.${name}`,
    `"${name}"`,
    `main."${name}"`,
    `[${name}]`,
    `\`${name}\``,
    `'${name}'`,
    `main . ${name}`,
    `main/**/.${name}`,
    `/* x */${name}`,
    `main.--\n${name}`,
  ];

  it("#229 returns only the user's own rows, however the table is named", async () => {
    for (const user of USERS()) {
      for (const table of TABLES) {
        for (const name of SPELLINGS(table)) {
          const r = await query(user.token, `SELECT * FROM ${name}`);
          expect(r.isError, `${user.name} ${name}: ${r.text}`).toBe(false);
          expect(r.text, `${user.name} ${name}`).toContain(user.mine);
          expect(r.text, `${user.name} ${name}`).not.toContain(user.other);
        }
      }
    }
  });

  it("#229 joins, subqueries, unions and CTEs see only the user's rows", async () => {
    for (const user of USERS()) {
      const r = await query(
        user.token,
        "WITH s AS (SELECT notes AS t FROM main.sessions) SELECT t FROM s UNION ALL SELECT note FROM checkins " +
          "UNION ALL SELECT (SELECT group_concat(body_part) FROM injuries) UNION ALL " +
          "SELECT p.value FROM sessions a JOIN profile p ON p.key = 'goal'",
      );
      expect(r.isError, r.text).toBe(false);
      expect(JSON.parse(r.text)).toHaveLength(4);
      expect(r.text).not.toContain(user.other);
    }
  });

  it("#229 users, feedback, secrets, sqlite_master and pragma_* are refused", async () => {
    for (const user of USERS()) {
      for (const sql of [
        "SELECT * FROM users",
        "SELECT * FROM main.[users]",
        "SELECT * FROM app_feedback",
        "SELECT * FROM _routine_secrets",
        "SELECT * FROM sqlite_master",
        'SELECT sql FROM main."sqlite_schema"',
        "SELECT * FROM pragma_table_info('sessions')",
        "SELECT * FROM PRAGMA_table_list",
      ]) {
        const r = await query(user.token, sql);
        expect(r.isError, `${sql}: ${r.text}`).toBe(true);
        expect(r.text, sql).toMatch(/can't be queried/);
      }
    }
  });

  it("#229 the user comes from the token, not from the tool's arguments", async () => {
    const r = await call(tokenB, "query", { sql: "SELECT notes FROM sessions", user_id: 1, user: 1 });
    expect(r.text).toContain(MEMBER);
    expect(r.text).not.toContain(OWNER);
  });

  it("#229 get_schema shows the tables query has and no others", async () => {
    for (const user of USERS()) {
      const { text, isError } = await call(user.token, "get_schema");
      expect(isError, text).toBe(false);
      expect(text).toContain("CREATE TABLE sessions");
      expect(text).not.toMatch(/CREATE TABLE "?(users|app_feedback)\b|_routine_secrets|token_hash|is_owner/);
    }
  });
});
