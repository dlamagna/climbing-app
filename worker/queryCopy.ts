// Free-form SQL runs here, never on D1 (#229): one Durable Object per user, holding a private copy that contains only
// that user's rows. Filtering the shared database is not a boundary (the other rows stay reachable, spike #213), so
// the SQL runs where those rows do not exist. The Worker reads the rows through the
// user's scoped handle and hands them over (worker/privateQuery.ts). The object's env holds the DB binding like every
// Durable Object of this Worker, but nothing here uses it. See docs/query.md.
//
// One call builds the tables, copies the rows in, runs the SQL and rolls back, all inside one synchronous
// transaction. So the copy is never committed (not even when the call fails or the object is stopped half way), and
// no other call can run in between. Only the day's usage counters are stored.
import { DurableObject } from "cloudflare:workers";

/** The tables a user can query. A new table with a user_id goes here or below; queryCopy.test.ts fails until then. */
export const QUERY_TABLES: readonly string[] = [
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
/** Tables with a user_id that are never copied: secrets, and feedback, which is private until approved (#147). */
export const QUERY_EXCLUDED_TABLES: readonly string[] = ["_routine_secrets", "app_feedback"];

/**
 * Limits per user and UTC day. The free plan's daily quotas are shared by the whole account. The read limit cannot
 * stop a single statement: one large join can read more than the account's 5 million rows before it returns, and then
 * query fails for everyone until 00:00 UTC (docs/query.md). It does stop that statement being repeated.
 */
export const MAX_QUERIES_PER_DAY = 100;
export const MAX_COPIED_ROWS_PER_DAY = 20_000; // the plan allows 100,000 rows written a day
export const MAX_READ_ROWS_PER_DAY = 500_000; // and 5 million rows read
/** Charged as rows read for a statement that does not compile (its EXPLAIN fails), which reads none. */
export const FAILED_QUERY_ROWS = 1_000;
/** Limits per result. */
export const MAX_RESULT_ROWS = 500;
export const MAX_RESULT_BYTES = 256 * 1024;

export type Value = string | number | null | ArrayBuffer;

export interface CopyTable {
  name: string;
  columns: { name: string; type: string; pk: boolean }[];
  rows: Value[][]; // in column order
}

export interface QueryResult {
  rows: Record<string, Value>[];
  truncated: boolean;
}

interface Usage {
  day: string;
  queries: number;
  copied: number;
  read: number;
}

/** What is used of a Durable Object's SQLite storage; tests and the demo stand in for it. */
export interface CopyStorage {
  sql: { exec(query: string, ...bindings: any[]): { columnNames: string[]; raw(): Iterable<unknown[]>; readonly rowsRead: number } };
  kv: { get<T>(key: string): T | undefined; put<T>(key: string, value: T): void };
  transactionSync<T>(closure: () => T): T;
  sync(): Promise<void>;
}

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;
const bytes = (text: string) => new TextEncoder().encode(text).length;
const ROLL_BACK = Symbol("roll back the copy");

export class QueryCopy<Env = unknown> extends DurableObject<Env> {
  private turn: Promise<unknown> = Promise.resolve();

  // One call at a time, so no call sees the budget another has charged up front and not yet settled.
  private inTurn<T>(call: () => Promise<T>): Promise<T> {
    const result = this.turn.then(call);
    this.turn = result.catch(() => undefined);
    return result;
  }

  private get store(): CopyStorage {
    return this.ctx.storage as unknown as CopyStorage;
  }

  private usage(): Usage {
    const day = new Date().toISOString().slice(0, 10);
    const stored = this.store.kv.get<Usage>("usage");
    return stored?.day === day ? stored : { day, queries: 0, copied: 0, read: 0 };
  }

  private spend(more: Partial<Omit<Usage, "day">>): void {
    const now = this.usage();
    this.store.kv.put("usage", {
      day: now.day,
      queries: now.queries + (more.queries ?? 0),
      copied: now.copied + (more.copied ?? 0),
      read: now.read + (more.read ?? 0),
    });
  }

  private refuse(what: string): never {
    throw new Error(`Daily query limit reached (${what}). It resets at 00:00 UTC; get_overview and get_report still work.`);
  }

  /**
   * Counts a query before any of its rows are read, and stores the count so a query that is killed still counts.
   * Returns the day it was counted on and how many rows the user can still copy that day; run() takes the day back.
   */
  reserve(): Promise<{ day: string; allowance: number }> {
    return this.inTurn(async () => {
      const used = this.usage();
      if (used.queries >= MAX_QUERIES_PER_DAY) this.refuse(`${MAX_QUERIES_PER_DAY} queries`);
      if (used.read >= MAX_READ_ROWS_PER_DAY) this.refuse("too many rows read");
      this.spend({ queries: 1 });
      await this.store.sync();
      return { day: used.day, allowance: Math.max(0, MAX_COPIED_ROWS_PER_DAY - used.copied) };
    });
  }

  /** Builds the copy, runs one statement on it and throws the copy away. */
  run(tables: CopyTable[], sql: string, day: string): Promise<QueryResult> {
    return this.inTurn(() => this.runOnCopy(tables, sql, day));
  }

  private async runOnCopy(tables: CopyTable[], sql: string, day: string): Promise<QueryResult> {
    const count = tables.reduce((n, t) => n + t.rows.length, 0);
    const used = this.usage();
    // The rows were read up to the reserved day's allowance, which a new day would not match.
    if (used.day !== day) throw new Error("The day changed (00:00 UTC) while the query was being prepared: try again.");
    if (used.copied + count > MAX_COPIED_ROWS_PER_DAY) this.refuse("too many rows copied; a query naming fewer tables copies less");
    if (used.read >= MAX_READ_ROWS_PER_DAY) this.refuse("too many rows read");
    // The rest of the read budget is charged before the statement runs and settled after it, so one that fails or
    // is stopped by the runtime leaves it spent and cannot be repeated.
    const rest = MAX_READ_ROWS_PER_DAY - used.read;
    // Written as a whole record, so it stays with the day it was charged on even if 00:00 UTC passes meanwhile.
    const charged: Usage = { ...used, copied: used.copied + count, read: used.read + rest };
    this.store.kv.put("usage", charged);
    await this.store.sync();

    // Nothing below awaits, so the transaction cannot be interleaved.
    const { sql: db } = this.store;
    const result: QueryResult = { rows: [], truncated: false };
    let read = 0; // what the statement is charged in the end: nothing while the copy is being built
    try {
      this.store.transactionSync(() => {
        for (const table of tables) {
          // A single INTEGER primary key is the rowid, so ids and rowid match the real table.
          const keys = table.columns.filter((c) => c.pk);
          const rowid = keys.length === 1 && /^integer$/i.test(keys[0].type) ? keys[0].name : null;
          const columns = table.columns.map(
            (c) => `${quoted(c.name)} ${c.type.replace(/[^A-Za-z ]/g, "")}${c.name === rowid ? " PRIMARY KEY" : ""}`,
          );
          db.exec(`CREATE TABLE ${quoted(table.name)} (${columns.join(", ")})`);
          const insert = `INSERT INTO ${quoted(table.name)} VALUES (${table.columns.map(() => "?").join(", ")})`;
          for (const row of table.rows) db.exec(insert, ...row);
        }
        // EXPLAIN compiles the statement without reading a row, so it tells a typo from a failure while running.
        read = FAILED_QUERY_ROWS;
        db.exec(`EXPLAIN ${sql}`);
        read = rest; // and so it stays if the statement fails from here on
        const cursor = db.exec(sql);
        let size = 0;
        for (const values of cursor.raw()) {
          const row = Object.fromEntries(cursor.columnNames.map((name, i) => [name, values[i] as Value]));
          size += bytes(JSON.stringify(row));
          if (result.rows.length === MAX_RESULT_ROWS || size > MAX_RESULT_BYTES) {
            result.truncated = true;
            break;
          }
          result.rows.push(row);
        }
        read = cursor.rowsRead;
        throw ROLL_BACK;
      });
    } catch (e) {
      if (e !== ROLL_BACK) throw e;
    } finally {
      this.store.kv.put("usage", { ...charged, read: used.read + read });
    }
    if (result.truncated && !result.rows.length) throw new Error("The result is too large: select fewer or shorter columns.");
    return result;
  }
}
