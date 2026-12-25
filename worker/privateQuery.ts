// The Worker's side of the `query` tool (#229): picks the requesting user's copy, reads their rows through their scoped
// handle and runs the SQL there. Every failure is an error: nothing here ever runs the SQL on the shared database.
import { QUERY_TABLES, type CopyTable, MAX_COPIED_ROWS_PER_DAY, type QueryResult, type Value } from "./queryCopy";
import { type UserEnv, tableLayout } from "./requestDb";

// SQL cannot reach a table without writing its name, so only the named ones need copying.
const named = (sql: string, table: string) => new RegExp(`(?<![A-Za-z0-9_])${table}(?![A-Za-z0-9_])`, "i").test(sql);

export async function privateQuery(env: UserEnv, sql: string): Promise<QueryResult> {
  if (!env.QUERY_COPY) throw new Error("query is not available on this deployment");
  // Chosen from the authenticated user id, never from anything in the request's arguments.
  const copy = env.QUERY_COPY.getByName(`user:${env.db.userId}`);
  await copy.reserve();

  const names = QUERY_TABLES.filter((t) => named(sql, t));
  const layouts = await Promise.all(names.map((t) => tableLayout(env, t)));
  // One batch, so all the tables are read at the same moment.
  const results = names.length
    ? await env.db.batch<Record<string, Value>>(names.map((t) => env.db.prepare(`SELECT * FROM ${t} LIMIT ${MAX_COPIED_ROWS_PER_DAY + 1}`)))
    : [];
  const tables: CopyTable[] = names.map((name, i) => ({
    name,
    columns: layouts[i],
    rows: results[i].results.map((row) => layouts[i].map((column) => row[column.name])),
  }));
  return copy.run(tables, sql);
}
