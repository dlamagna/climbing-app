// The query tool's Durable Object (worker/queryCopy.ts), stood in for by one sql.js database in the browser.
import type { Database, SqlValue } from "sql.js";

export function demoCopyStorage(db: Database) {
  const values = new Map<string, unknown>();
  return {
    sql: {
      exec(query: string, ...bindings: SqlValue[]) {
        const statement = db.prepare(query);
        const rows: SqlValue[][] = [];
        try {
          statement.bind(bindings);
          const columnNames = statement.getColumnNames();
          while (statement.step()) rows.push(statement.get());
          return { columnNames, raw: () => rows, rowsRead: rows.length };
        } finally {
          statement.free();
        }
      },
    },
    kv: {
      get: <T>(key: string) => values.get(key) as T | undefined,
      put: (key: string, value: unknown) => void values.set(key, value),
    },
    transactionSync<T>(closure: () => T): T {
      db.run("BEGIN");
      try {
        const out = closure();
        db.run("COMMIT");
        return out;
      } catch (e) {
        db.run("ROLLBACK");
        throw e;
      }
    },
    sync: async () => {},
  };
}
