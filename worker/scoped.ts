// The scoped database handle (#182). Data-access code receives a ScopedDb, never the raw D1Database, so a query can
// not forget whose rows it is about: every statement is rewritten so that it only sees the user's rows, every insert
// carries the user's id, and tables without a user_id column are not reachable.
//
// Raw access is a compile error: ScopedDb has a #private field, so TypeScript treats it as a nominal type. A
// D1Database is not assignable to it (and it is not assignable to D1Database), and the only way to get one is
// scoped(), which the request entry points call once with the authenticated user's id.
//
// The call patterns are the ones D1 has: db.prepare(sql).bind(...).all() / first() / run() / raw(), and db.batch([...]).
// The user id is written into the SQL text as an integer literal (it is checked to be a positive integer), so bind
// positions are untouched and queries convert by only changing the type of the db parameter.
//
// Rewriting rules (anything else is rejected with an Error, so a query that cannot be scoped fails loudly in tests):
//   FROM / JOIN t       becomes  FROM (SELECT * FROM t WHERE user_id = N) AS t   (an alias is kept)
//   UPDATE / DELETE t   gets     WHERE user_id = N AND (original condition)
//   INSERT INTO t (...) gets     user_id added to the column list and N to every VALUES tuple or the SELECT list
// Fail closed: anything the rewriter cannot prove it scoped is refused when the statement is prepared. Refused:
//   - SQL comments (a comment could swallow the appended filter), quoted identifiers, several statements;
//   - tables without user_id (users, d1_migrations, sqlite_*, pragma_*), named anywhere in the statement;
//   - any comma in a FROM clause, parenthesised table sources, named windows, table functions other than
//     json_each / json_tree, CTE-led writes, CTEs named like a table;
//   - REPLACE and OR REPLACE on any verb (a colliding global id could delete another user's row);
//   - user_id named in an insert column list or anywhere in a SET list (row-value forms included);
//   - ON CONFLICT without a target that includes user_id (the one exception is a parent-key target, see
//     PARENT_KEY_TARGETS); every DO UPDATE is also guarded with user_id;
//   - INSERT without a column list, UPDATE ... FROM, compound SELECTs feeding an INSERT.
// After rewriting, a final scan throws if a user table is still a bare identifier outside the generated subqueries.
// worker/scopedDifferential.test.ts runs every statement the worker prepares, and the hostile ones, against two users.

/** Every table with a user_id column. A schema test (scoped.test.ts) keeps this equal to the migrated schema. */
export const SCOPED_TABLES: readonly string[] = [
  "_routine_secrets",
  "app_feedback",
  "benchmarks",
  "checkins",
  "climber_notes",
  "coach_notes",
  "coach_questions",
  "coach_runs",
  "connector_use",
  "gym_colors",
  "hang_logs",
  "injuries",
  "injury_updates",
  "plan",
  "profile",
  "routine_starts",
  "sessions",
  "timer_presets",
];
const SCOPED = new Set(SCOPED_TABLES);

const ALIAS_STOP_WORDS =
  "where on using left right inner cross natural join group order limit union except intersect returning set values window having not and or full outer indexed select";
const ALIAS_STOP = new Set(ALIAS_STOP_WORDS.split(" "));
const SOURCE_RE = new RegExp(`\\b(from|join)(\\s+)(\\w+)(\\s+(?:as\\s+)?(?!(?:${ALIAS_STOP_WORDS.split(" ").join("|")})\\b)(\\w+))?`, "gi");

/** Tables that exist but have no user_id: never reachable, and their names may not appear anywhere in a statement. */
export const UNSCOPED_TABLES: readonly string[] = ["users", "d1_migrations"];
const UNSCOPED_NAME = /(?<!\w)(?:users|d1_\w+|sqlite_\w*|pragma_\w+|_cf_\w+)(?![\w])/i;
/** Table-valued functions a statement may read. Everything else, notably pragma_*, is refused. */
const TABLE_FUNCTIONS = new Set(["json_each", "json_tree"]);
/** Upsert targets without user_id that are still safe: the key is a global surrogate parent id, and the DO UPDATE is
 * guarded with user_id anyway (see below), so a collision with another user's row changes nothing. */
const PARENT_KEY_TARGETS = new Set(["benchmarks:session_id,name", "injury_updates:injury_id,date"]);

// Blank out string literals (same length) so keyword searches cannot be fooled by text. Comments and quoted
// identifiers are refused: a comment could swallow the filter appended to the end of a statement, and a quoted name
// could hide a table from the checks.
function mask(sql: string): string {
  let out = "";
  for (let i = 0; i < sql.length; ) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === "--" || two === "/*") {
      throw new Error("scoped: comments are not allowed in statements");
    } else if (c === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= sql.length) throw new Error("scoped: unterminated string literal");
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") j += 2;
          else break;
        } else j++;
      }
      out += "'" + " ".repeat(j - i - 1) + "'";
      i = j + 1;
    } else if (c === '"' || c === "`" || c === "[") {
      throw new Error("scoped: quoted identifiers are not allowed");
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

interface Edit {
  at: number;
  end: number;
  text: string;
}

// The first paren-depth-0 match of `re` at or after `from`, or null.
function topLevel(m: string, re: RegExp, from = 0): { index: number; end: number } | null {
  const g = new RegExp(re.source, "gi");
  let depth = 0;
  for (let i = from; i < m.length; i++) {
    const c = m[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0) {
      g.lastIndex = i;
      const hit = g.exec(m);
      if (hit && hit.index === i && (i === 0 || !/\w/.test(m[i - 1]))) return { index: i, end: i + hit[0].length };
    }
  }
  return null;
}

// The matching close paren of the one at `open`.
function closeOf(m: string, open: number): number {
  let depth = 0;
  for (let i = open; i < m.length; i++) {
    if (m[i] === "(") depth++;
    else if (m[i] === ")" && --depth === 0) return i;
  }
  throw new Error("scoped: unbalanced parentheses");
}

const TAIL = /(returning|order\s+by|limit)\b/;
const UPSERT_TAIL = /(returning|on\s+conflict)\b/;

// Applies the edits and records where in the output the generated text sits, so the final scan can tell text the
// rewriter wrote from text the caller wrote. Equal positions keep the order the edits were added in (last added first).
function applyEdits(sql: string, edits: Edit[]): { out: string; generated: [number, number][] } {
  const ordered = edits.map((e, i) => ({ ...e, i })).sort((a, b) => a.at - b.at || a.end - b.end || b.i - a.i);
  let out = "";
  let pos = 0;
  const generated: [number, number][] = [];
  for (const e of ordered) {
    out += sql.slice(pos, e.at);
    generated.push([out.length, out.length + e.text.length]);
    out += e.text;
    pos = e.end;
  }
  return { out: out + sql.slice(pos), generated };
}

// Names defined by WITH clauses (and nowhere else): `WITH [RECURSIVE] name [(cols)] AS [[NOT] MATERIALIZED] (...) [, ...]`.
function cteNames(m: string): string[] {
  const names: string[] = [];
  for (const w of m.matchAll(/\bwith\b(?:\s+recursive\b)?/gi)) {
    let p = w.index + w[0].length;
    for (;;) {
      const head = /^\s*(\w+)\s*(\([^)]*\))?\s*as\s*(?:not\s+materialized\s*|materialized\s*)?\(/i.exec(m.slice(p));
      if (!head) throw new Error("scoped: could not read the WITH clause");
      names.push(head[1].toLowerCase());
      p = closeOf(m, p + head[0].length - 1) + 1;
      const comma = /^\s*,/.exec(m.slice(p));
      if (!comma) break;
      p += comma[0].length;
    }
  }
  return names;
}

const isRealTable = (n: string) => SCOPED.has(n) || UNSCOPED_NAME.test(n);

export function scopeSql(original: string, userId: number): string {
  if (!Number.isInteger(userId) || userId < 1) throw new Error("scoped: user id must be a positive integer");
  const sql = original.replace(/;\s*$/, "");
  const m = mask(sql);
  if (m.includes(";")) throw new Error("scoped: one statement at a time");
  const verb = /^\s*(\w+)/.exec(m)?.[1]?.toLowerCase();
  if (!verb || !["select", "with", "insert", "replace", "update", "delete"].includes(verb)) {
    throw new Error(`scoped: statement type not allowed: ${verb ?? "(empty)"}`);
  }
  // REPLACE (and OR REPLACE on any verb) deletes whatever row collides on a key, and a surrogate id is global, so it
  // could delete another user's row.
  if (verb === "replace" || /^\s*(?:insert|update)\s+or\s+replace\b/i.test(m)) {
    throw new Error("scoped: REPLACE is not allowed, use INSERT ... ON CONFLICT (user_id, ...) DO UPDATE");
  }
  if (verb === "with" && topLevel(m, /(insert|update|delete|replace)\b/)) throw new Error("scoped: CTE-led writes are not supported");
  if (/\bwindow\b/i.test(m)) throw new Error("scoped: named windows are not supported");
  // Tables without user_id, system tables and pragma functions are not named anywhere, not even as an alias.
  if (UNSCOPED_NAME.test(m)) throw new Error("scoped: table is not reachable through a scoped handle");
  rejectUnscopableSources(m);
  // `x IN tablename` reads the whole table without a FROM, and a schema-qualified name (main.t, temp.t) reaches a
  // table by a path the rewriter does not see. Neither is allowed.
  if (/\bin\s+[A-Za-z_]/i.test(m)) throw new Error("scoped: IN needs a parenthesised list or subquery, not a table name");
  if (/(?<![\w.])(?:main|temp)\s*\./i.test(m) || /[\w]\s*\.\s*[\w]+\s*\.\s*[\w]/.test(m)) throw new Error("scoped: schema-qualified names are not allowed");
  const N = String(userId);
  const edits: Edit[] = [];
  const ctes = new Set(cteNames(m));
  for (const c of ctes) {
    if (isRealTable(c)) throw new Error(`scoped: a CTE may not be named like a table (CTE ${c})`);
  }
  const requireScoped = (t: string) => {
    if (!SCOPED.has(t.toLowerCase())) throw new Error(`scoped: table is not reachable through a scoped handle: ${t}`);
  };

  // The write target, if any.
  let skipAt = -1; // position of the target table name (not rewritten as a FROM source)
  const ins = /^\s*insert\s+(?:or\s+\w+\s+)?into\s+(\w+)\s*(\()?/i.exec(m);
  const upd = /^\s*update\s+(?:or\s+\w+\s+)?(\w+)/i.exec(m);
  const del = /^\s*delete\s+from\s+(\w+)/i.exec(m);
  if (ins) {
    const table = ins[1].toLowerCase();
    requireScoped(table);
    if (!ins[2]) throw new Error("scoped: INSERT needs a column list");
    const open = ins[0].length - 1;
    const close = closeOf(m, open);
    if (/\buser_id\b/i.test(m.slice(open, close))) throw new Error("scoped: do not name user_id in an insert, the handle sets it");
    edits.push({ at: close, end: close, text: ", user_id" });
    let p = close + 1;
    while (/\s/.test(m[p] ?? "")) p++;
    const rest = m.slice(p);
    if (/^values\b/i.test(rest)) {
      p += 6;
      for (;;) {
        while (/\s/.test(m[p] ?? "")) p++;
        if (m[p] !== "(") throw new Error("scoped: malformed VALUES");
        const c = closeOf(m, p);
        edits.push({ at: c, end: c, text: `, ${N}` });
        p = c + 1;
        while (/\s/.test(m[p] ?? "")) p++;
        if (m[p] === ",") p++;
        else break;
      }
    } else if (/^select\b/i.test(rest)) {
      if (topLevel(m, /(union|intersect|except)\b/, p)) throw new Error("scoped: compound SELECT in an INSERT is not supported");
      const stop = topLevel(m, /(from|where|group|order|limit|window|having|on\s+conflict|returning)\b/, p);
      const at = stop ? stop.index : m.length;
      edits.push({ at, end: at, text: `, ${N} ` });
    } else {
      throw new Error("scoped: INSERT needs VALUES or SELECT");
    }
    upserts(m, table, p, N, edits);
  } else if (upd) {
    requireScoped(upd[1]);
    const set = topLevel(m, /set\b/, upd[0].length);
    if (!set) throw new Error("scoped: UPDATE without SET");
    if (topLevel(m, /from\b/, set.end)) throw new Error("scoped: UPDATE ... FROM is not supported");
    const where = topLevel(m, /where\b/, set.end);
    const setEnd = where ? where.index : (topLevel(m, TAIL, set.end)?.index ?? m.length);
    // Any mention, so row-value forms such as SET (user_id, x) = (...) are refused too.
    if (/\buser_id\b/i.test(m.slice(set.end, setEnd))) throw new Error("scoped: do not set user_id");
    addFilter(m, where, set.end, N, edits, TAIL);
  } else if (del) {
    requireScoped(del[1]);
    skipAt = del[0].length - del[1].length;
    addFilter(m, topLevel(m, /where\b/, del[0].length), del[0].length, N, edits, TAIL);
  }

  // Every other table reference is a read source.
  for (const r of m.matchAll(SOURCE_RE)) {
    const name = r[3];
    const nameAt = r.index + r[1].length + r[2].length;
    if (nameAt === skipAt) continue;
    if (m.slice(nameAt + name.length).trimStart().startsWith("(")) {
      if (!TABLE_FUNCTIONS.has(name.toLowerCase())) throw new Error(`scoped: table function not allowed: ${name}`);
      continue;
    }
    if (ctes.has(name.toLowerCase())) continue;
    requireScoped(name);
    const aliasWord = r[5] && !ALIAS_STOP.has(r[5].toLowerCase()) ? r[5] : null;
    const end = aliasWord ? r.index + r[0].length : nameAt + name.length;
    edits.push({ at: nameAt, end, text: `(SELECT * FROM ${name} WHERE user_id = ${N}) AS ${aliasWord ?? name}` });
  }
  const { out, generated } = applyEdits(sql, edits);
  assertNoBareTables(mask(out), generated, m);
  return out;
}

// ON CONFLICT clauses of an INSERT. Each needs a target that includes user_id (or is an allowed parent-key target),
// so a conflict can only ever be with the user's own row, and each DO UPDATE is guarded with user_id regardless.
function upserts(m: string, table: string, from: number, N: string, edits: Edit[]) {
  const starts = [...m.slice(from).matchAll(/\bon\s+conflict\b/gi)].map((x) => from + x.index);
  for (const at of starts) {
    const head = /^on\s+conflict\s*\(([^)]*)\)\s*(?:where\b[^]*?)?do\s+(nothing|update\s+set\b)/i.exec(m.slice(at));
    const loose = /^on\s+conflict\s*(?:\(([^)]*)\))?/i.exec(m.slice(at))!;
    if (!loose[1]) throw new Error("scoped: ON CONFLICT needs a target that includes user_id");
    const cols = loose[1].split(",").map((c) => c.trim().toLowerCase());
    if (!cols.includes("user_id") && !PARENT_KEY_TARGETS.has(`${table}:${cols.join(",")}`)) {
      throw new Error("scoped: ON CONFLICT target must include user_id");
    }
    if (!head) throw new Error("scoped: unsupported ON CONFLICT clause");
    if (/^update/i.test(head[2])) {
      const setEnd = at + head[0].length;
      const stop = topLevel(m, UPSERT_TAIL, setEnd);
      const clauseEnd = stop ? stop.index : m.length;
      const where = topLevel(m, /where\b/, setEnd);
      const w = where && where.index < clauseEnd ? where : null;
      const setPart = m.slice(setEnd, w ? w.index : clauseEnd);
      if (/\buser_id\b/i.test(setPart)) throw new Error("scoped: do not set user_id");
      // guard: only the user's own row can be updated
      if (w) {
        edits.push({ at: w.end, end: w.end, text: ` user_id = ${N} AND (` });
        edits.push({ at: clauseEnd, end: clauseEnd, text: ") " });
      } else {
        edits.push({ at: clauseEnd, end: clauseEnd, text: ` WHERE user_id = ${N} ` });
      }
    }
  }
}

// FROM clauses the rewriter cannot scope are refused rather than passed through:
//  - a comma anywhere in a FROM clause (a comma join after a CTE, a table function or a subquery would leave the next
//    table unscoped; the next source is not seen by the FROM/JOIN matcher), and
//  - a parenthesised source that is not a plain subquery, such as FROM (sessions) or FROM (a JOIN b ...).
function rejectUnscopableSources(m: string) {
  if (/\b(?:from|join)\s*\(\s*(?!select\b|with\b|values\b)/i.test(m)) throw new Error("scoped: parenthesised table sources are not supported");
  for (const f of m.matchAll(/\bfrom\b/gi)) {
    let depth = 0;
    for (let i = f.index + 4; i < m.length; i++) {
      const c = m[i];
      if (c === "(") depth++;
      else if (c === ")") {
        if (--depth < 0) break;
      } else if (depth === 0) {
        if (c === ",") throw new Error("scoped: comma joins are not supported, use JOIN");
        if (/^(where|group|order|limit|union|except|intersect|returning|window|having|on\s+conflict)\b/i.test(m.slice(i)) && !/\w/.test(m[i - 1])) break;
      }
    }
  }
}

// Final safety net on the rewritten statement: a user table name may appear as a bare identifier only
//  - inside text the rewriter generated (positions recorded by applyEdits), or as the write target at the start; or
//  - as a column alias the caller wrote after AS in the original statement (`COUNT(*) AS sessions`), and references
//    to that alias, unless the word follows FROM, JOIN, IN, INTO or UPDATE, where a table would be read.
// Tokens next to a dot (sessions.date) are column references and are ignored (schema-qualified paths are refused
// earlier).
function assertNoBareTables(out: string, generated: [number, number][], original: string) {
  const target = /^\s*(?:insert\s+(?:or\s+\w+\s+)?into|update(?:\s+or\s+\w+)?|delete\s+from)\s+(\w+)/i.exec(out);
  const targetAt = target ? target.index + target[0].length - target[1].length : -1;
  const aliases = new Set([...original.matchAll(/\bas\s+(\w+)/gi)].map((a) => a[1].toLowerCase()));
  for (const t of SCOPED_TABLES) {
    for (const hit of out.matchAll(new RegExp(`(?<![.\\w])${t}(?![.\\w])`, "gi"))) {
      const at = hit.index;
      if (at === targetAt || generated.some(([from, to]) => at >= from && at < to)) continue;
      const before = out.slice(0, at);
      if (aliases.has(t) && !/\b(from|join|in|into|update)\s*$/i.test(before)) continue;
      throw new Error(`scoped: could not scope a reference to ${t}`);
    }
  }
}

function addFilter(m: string, where: { index: number; end: number } | null, from: number, N: string, edits: Edit[], tailRe: RegExp) {
  const tail = topLevel(m, tailRe, where ? where.end : from);
  const tailAt = tail ? tail.index : m.length;
  if (where) {
    edits.push({ at: where.end, end: where.end, text: ` user_id = ${N} AND (` });
    edits.push({ at: tailAt, end: tailAt, text: ") " });
  } else {
    edits.push({ at: tailAt, end: tailAt, text: ` WHERE user_id = ${N} ` });
  }
}

const owners = new WeakMap<ScopedStatement, { stmt: D1PreparedStatement; userId: number }>();

export class ScopedStatement {
  constructor(stmt: D1PreparedStatement, userId: number) {
    owners.set(this, { stmt, userId });
  }
  bind(...values: unknown[]): ScopedStatement {
    const o = owners.get(this)!;
    return new ScopedStatement(o.stmt.bind(...values), o.userId);
  }
  all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return owners.get(this)!.stmt.all<T>();
  }
  first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const s = owners.get(this)!.stmt;
    return (column === undefined ? s.first<T>() : s.first<T>(column)) as Promise<T | null>;
  }
  run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return owners.get(this)!.stmt.run<T>();
  }
  raw<T = unknown[]>(): Promise<T[]> {
    return owners.get(this)!.stmt.raw<T>();
  }
}

// One object per (database, user), for per-isolate caches that must not be shared between users.
const cacheKeys = new WeakMap<D1Database, Map<number, object>>();

export class ScopedDb {
  readonly #db: D1Database; // #private makes the type nominal: a D1Database is not a ScopedDb (compile error)
  readonly userId: number;
  constructor(db: D1Database, userId: number) {
    if (!Number.isInteger(userId) || userId < 1) throw new Error("scoped: user id must be a positive integer");
    this.#db = db;
    this.userId = userId;
  }
  get cacheKey(): object {
    let users = cacheKeys.get(this.#db);
    if (!users) cacheKeys.set(this.#db, (users = new Map()));
    let key = users.get(this.userId);
    if (!key) users.set(this.userId, (key = {}));
    return key;
  }
  prepare(sql: string): ScopedStatement {
    return new ScopedStatement(this.#db.prepare(scopeSql(sql, this.userId)), this.userId);
  }
  batch<T = unknown>(stmts: ScopedStatement[]): Promise<D1Result<T>[]> {
    const raw = stmts.map((s) => {
      const o = owners.get(s);
      if (!o || o.userId !== this.userId) throw new Error("scoped: statement belongs to another handle");
      return o.stmt;
    });
    return this.#db.batch<T>(raw);
  }
}

/** The one place a raw D1Database becomes a scoped handle: call it once per request with the authenticated user. */
export function scoped(db: D1Database, userId: number): ScopedDb {
  return new ScopedDb(db, userId);
}
