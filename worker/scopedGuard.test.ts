// Structural guard (#182, #208): application code must not touch the raw database. The only code that may name
// D1Database or read env.DB is the bootstrap that builds the scoped handle. Files that still do (until the REST routes
// and MCP tools are converted, #183 and #184) are listed in LEGACY; the list may only shrink: a new file is rejected,
// and a listed file that no longer touches the raw database must be removed from it.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = import.meta.dirname;
// The binding can be reached as env.DB, c.env.DB, a destructured { DB }, env["DB"] or through a local alias of any of them,
// so any DB identifier or bracket access counts. String literals are blanked first so text such as "DB error" is not
// a hit; the bracket form is checked on the raw code because its key is a string.
const BRACKET = /\[\s*(["'`])DB\1\s*\]/;
const NAMES = /\bD1Database\b|\bD1PreparedStatement\b|\bDB\b/;
const STRING = /(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g;
// Text in a string is blanked, but the expressions inside a template literal's ${...} stay visible: they are code.
const blank = (src: string) =>
  src.replace(STRING, (str) => (str[0] === "`" ? '""' + [...str.matchAll(/\$\{([^}]*)\}/g)].map((e) => ` ${e[1]} `).join("") : '""'));
const hitsRaw = (src: string) => BRACKET.test(src) || NAMES.test(blank(src));

// Bootstrap and compile-time checks that legitimately name the raw types.
// users.ts looks users up by token before any handle exists, and works on the users table, which has no user_id.
const ALLOWED = new Set(["scoped.ts", "scoped.typecheck.ts", "users.ts"]);

// To be emptied by #183 (REST) and #184 (MCP). Do not add to it.
const LEGACY = new Set([
  "autoStart.ts",
  "checkins.ts",
  "coach.ts",
  "coachSwitch.ts",
  "connector.ts",
  "db.ts",
  "feedbackBridge.ts",
  "index.ts",
  "injuries.ts",
  "mcp-coach.ts",
  "mcp-common.ts",
  "mcp-prompts.ts",
  "mcp-writes.ts",
  "mcp.ts",
  "routineSecrets.ts",
  "routines.ts",
  "sessions.ts",
  "setup.ts",
  "sharedFeedback.ts",
  "timerLog.ts",
]);

// Comments may mention the names; only code counts.
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/.*$/gm, "");

const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "testkit.ts");
const touching = files.filter((f) => hitsRaw(code(readFileSync(join(dir, f), "utf8"))));

describe("raw database access (#182)", () => {
  it("only the bootstrap files and the legacy list touch the raw database", () => {
    const unexpected = touching.filter((f) => !ALLOWED.has(f) && !LEGACY.has(f));
    expect(unexpected, "use the ScopedDb handle (worker/scoped.ts) instead of D1Database / env.DB").toEqual([]);
  });

  it("the legacy list only holds files that still need converting", () => {
    const stale = [...LEGACY].filter((f) => !touching.includes(f));
    expect(stale, "remove these from LEGACY").toEqual([]);
  });

  it("the guard sees raw access (it is not matching nothing)", () => {
    expect(touching).toContain("index.ts");
    for (const bad of ["const x = c.env.DB;", "const { DB } = c.env;", 'const x = env["DB"];', "const x = env['DB'];", "const db = env.DB;", "function f(db: D1Database) {}", "const { DB: raw } = env;", "const x = `${c.env.DB}`;", "const q = `a ${env.DB} b`;"]) {
      expect(hitsRaw(code(bad)), bad).toBe(true);
    }
    for (const ok of ["const q = `text DB ${1 + 1} text`;", "// env.DB in a comment", 'throw new Error("DB error");', "const dbName = 1;", "const x = scoped(raw, 1);"]) {
      expect(hitsRaw(code(ok)), ok).toBe(false);
    }
  });
});
