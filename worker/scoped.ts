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
// Rejected: tables that are not user tables, quoted identifiers, any comma in a FROM clause, parenthesised table sources,
// CTE-led writes, CTEs named like user tables, REPLACE (it could delete another user's row by id), several statements, naming user_id in
// an insert column list or in a SET clause, ON CONFLICT targets without user_id, INSERT without a column list,
// UPDATE ... FROM, and compound SELECTs feeding an INSERT.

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

const ALIAS_STOP = new Set(
  "where on using left right inner cross natural join group order limit union except intersect returning set values window having not and or full outer indexed select".split(" "),
);

// Blank out string literals and comments (same length), and refuse quoted identifiers, so keyword searches cannot be
// fooled by text and a quoted table name cannot slip past the table check.
function mask(sql: string): string {
  let out = "";
  for (let i = 0; i < sql.length; ) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === "--") {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (two === "/*") {
      const end = sql.indexOf("*/", i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      out += " ".repeat(stop - i);
      i = stop;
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

// Index of the first paren-depth-0 match of `re` at or after `from`, or -1.
function topLevel(m: string, re: RegExp, from = 0): { index: number; end: number } | null {
  const g = new RegExp(re.source, "gi");
  g.lastIndex = from;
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

function applyEdits(sql: string, edits: Edit[]): string {
  let out = sql;
  for (const e of [...edits].sort((a, b) => b.at - a.at || b.end - a.end)) out = out.slice(0, e.at) + e.text + out.slice(e.end);
  return out;
}

export function scopeSql(original: string, userId: number): string {
  if (!Number.isInteger(userId) || userId < 1) throw new Error("scoped: user id must be a positive integer");
  const sql = original.replace(/;\s*$/, "");
  const m = mask(sql);
  if (m.includes(";")) throw new Error("scoped: one statement at a time");
  const verb = /^\s*(\w+)/.exec(m)?.[1]?.toLowerCase();
  if (!verb || !["select", "with", "insert", "replace", "update", "delete"].includes(verb)) {
    throw new Error(`scoped: statement type not allowed: ${verb ?? "(empty)"}`);
  }
  if (verb === "replace" || /^\s*insert\s+or\s+replace\b/i.test(m)) {
    // REPLACE deletes whatever row collides on a key, and a surrogate id is global, so it could delete another user's row.
    throw new Error("scoped: REPLACE is not allowed, use INSERT ... ON CONFLICT (user_id, ...) DO UPDATE");
  }
  if (verb === "with" && topLevel(m, /(insert|update|delete|replace)\b/)) throw new Error("scoped: CTE-led writes are not supported");
  const N = String(userId);
  const edits: Edit[] = [];
  const ctes = new Set<string>();
  for (const c of m.matchAll(/(?:\bwith(?:\s+recursive)?|,)\s*(\w+)\s*(?:\([^)]*\))?\s+as\s*(?:not\s+materialized\s*|materialized\s*)?\(/gi)) {
    if (SCOPED.has(c[1].toLowerCase())) throw new Error(`scoped: a CTE may not be named like a user table (CTE ${c[1]})`);
    ctes.add(c[1].toLowerCase());
  }
  rejectUnscopableSources(m);
  const requireScoped = (t: string) => {
    if (!SCOPED.has(t.toLowerCase())) throw new Error(`scoped: table is not reachable through a scoped handle: ${t}`);
  };

  // The write target, if any.
  let skipAt = -1; // position of the target table name (not rewritten as a FROM source)
  const ins = /^\s*(?:insert|replace)\s+(?:or\s+\w+\s+)?into\s+(\w+)\s*(\()?/i.exec(m);
  const upd = /^\s*update\s+(?:or\s+\w+\s+)?(\w+)/i.exec(m);
  const del = /^\s*delete\s+from\s+(\w+)/i.exec(m);
  if (ins) {
    requireScoped(ins[1]);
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
    for (const c of m.matchAll(/\bon\s+conflict\s*\(([^)]*)\)/gi)) {
      if (!/\buser_id\b/i.test(c[1])) throw new Error("scoped: ON CONFLICT target must include user_id");
    }
    const doUpd = topLevel(m, /do\s+update\s+set\b/, p);
    if (doUpd) {
      const stop = topLevel(m, /(where|returning)\b/, doUpd.end);
      if (/\buser_id\s*=/i.test(m.slice(doUpd.end, stop ? stop.index : m.length))) throw new Error("scoped: do not set user_id");
    }
  } else if (upd) {
    requireScoped(upd[1]);
    const set = topLevel(m, /set\b/, upd[0].length);
    if (!set) throw new Error("scoped: UPDATE without SET");
    if (topLevel(m, /from\b/, set.end)) throw new Error("scoped: UPDATE ... FROM is not supported");
    const where = topLevel(m, /where\b/, set.end);
    const setEnd = where ? where.index : (topLevel(m, TAIL, set.end)?.index ?? m.length);
    if (/\buser_id\s*=/i.test(m.slice(set.end, setEnd))) throw new Error("scoped: do not set user_id");
    addFilter(m, where, set.end, N, edits);
  } else if (del) {
    requireScoped(del[1]);
    skipAt = del[0].length - del[1].length;
    addFilter(m, topLevel(m, /where\b/, del[0].length), del[0].length, N, edits);
  }

  // Every other table reference is a read source.
  for (const r of m.matchAll(/\b(from|join)(\s+)(\w+)(\s+(?:as\s+)?(\w+))?/gi)) {
    const name = r[3];
    const nameAt = r.index + r[1].length + r[2].length;
    if (nameAt === skipAt) continue;
    if (m.slice(nameAt + name.length).trimStart().startsWith("(")) continue; // table-valued function such as json_each(...)
    if (ctes.has(name.toLowerCase())) continue;
    requireScoped(name);
    const aliasWord = r[5] && !ALIAS_STOP.has(r[5].toLowerCase()) ? r[5] : null;
    const end = aliasWord ? r.index + r[0].length : nameAt + name.length;
    if (/^\s*,/.test(m.slice(end))) throw new Error("scoped: comma joins are not supported, use JOIN");
    edits.push({ at: nameAt, end, text: `(SELECT * FROM ${name} WHERE user_id = ${N}) AS ${aliasWord ?? name}` });
  }
  const out = applyEdits(sql, edits);
  assertNoBareTables(mask(out), N, ctes);
  return out;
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

// Final safety net on the rewritten statement: no user table may still appear as a bare identifier token, except in
// the accepted places (our own generated subquery, the write target, which is also given user_id by construction).
// Tokens that are qualified (preceded or followed by a dot, such as sessions.date) are column references, not tables,
// so they are ignored. A column that happens to share a table's name would fail closed here: rename or alias it.
function assertNoBareTables(out: string, N: string, ctes: Set<string>) {
  const rest = out
    .replace(new RegExp(`\\(SELECT \\* FROM \\w+ WHERE user_id = ${N}\\)`, "g"), "(SCOPED)")
    .replace(/^(\s*(?:insert|replace)\s+(?:or\s+\w+\s+)?into\s+)\w+/i, "$1TARGET")
    .replace(/^(\s*update\s+(?:or\s+\w+\s+)?)\w+/i, "$1TARGET")
    .replace(/^(\s*delete\s+from\s+)\w+/i, "$1TARGET");
  for (const t of SCOPED_TABLES) {
    if (ctes.has(t)) continue;
    const bare = new RegExp(`(?<![.\\w])${t}(?![.\\w])`, "i");
    // our own alias: "(SCOPED) AS name"
    const left = rest.replace(new RegExp(`\\(SCOPED\\) AS ${t}\\b`, "gi"), "(SCOPED) AS _");
    if (bare.test(left)) throw new Error(`scoped: could not scope a reference to ${t}`);
  }
}

function addFilter(m: string, where: { index: number; end: number } | null, from: number, N: string, edits: Edit[]) {
  const tail = topLevel(m, TAIL, where ? where.end : from);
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

export class ScopedDb {
  readonly #db: D1Database; // #private makes the type nominal: a D1Database is not a ScopedDb (compile error)
  readonly userId: number;
  constructor(db: D1Database, userId: number) {
    if (!Number.isInteger(userId) || userId < 1) throw new Error("scoped: user id must be a positive integer");
    this.#db = db;
    this.userId = userId;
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
