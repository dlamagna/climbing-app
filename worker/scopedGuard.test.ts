// Structural guard (#182, #208): application code must not touch the raw database. The only code that may name
// D1Database or read env.DB is the bootstrap that builds the scoped handle and holds the few unscoped reads (the
// schema, and the owner's query tool). Nothing else may: the REST routes (#183) and MCP tools (#184) are converted.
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
// requestDb.ts declares the bindings and makes the handle; its other reads are of the schema, plus ownerQuery, the
// MCP query tool, which checks that the request is the owner's.
// users.ts looks users up by token before any handle exists, and works on the users table, which has no user_id.
const ALLOWED = new Set(["scoped.ts", "scoped.typecheck.ts", "users.ts", "requestDb.ts"]);

// Comments may mention the names; only code counts.
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/.*$/gm, "");

const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "testkit.ts");
const touching = files.filter((f) => hitsRaw(code(readFileSync(join(dir, f), "utf8"))));

describe("raw database access (#182)", () => {
  it("only the bootstrap files touch the raw database", () => {
    const unexpected = touching.filter((f) => !ALLOWED.has(f));
    expect(unexpected, "use the ScopedDb handle (worker/scoped.ts) instead of D1Database / env.DB").toEqual([]);
  });

  it("the guard sees raw access (it is not matching nothing)", () => {
    expect(touching).toContain("requestDb.ts");
    for (const bad of ["const x = c.env.DB;", "const { DB } = c.env;", 'const x = env["DB"];', "const x = env['DB'];", "const db = env.DB;", "function f(db: D1Database) {}", "const { DB: raw } = env;", "const x = `${c.env.DB}`;", "const q = `a ${env.DB} b`;"]) {
      expect(hitsRaw(code(bad)), bad).toBe(true);
    }
    for (const ok of ["const q = `text DB ${1 + 1} text`;", "// env.DB in a comment", 'throw new Error("DB error");', "const dbName = 1;", "const x = scoped(raw, 1);"]) {
      expect(hitsRaw(code(ok)), ok).toBe(false);
    }
  });
});
