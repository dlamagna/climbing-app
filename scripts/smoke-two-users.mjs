// Two-user smoke test (#192), to run before a release: `node scripts/smoke-two-users.mjs`. Starts `wrangler dev`
// with two users, writes different data as each through the app API and the connector, checks each sees only their
// own, then deactivates one and checks their tokens stop working.
// Never touches Cloudflare: --local on every call, a fresh database and made-up tokens in a temporary directory,
// and CLOUDFLARE_* variables are removed.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = join(root, "node_modules", ".bin", "wrangler");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CI: "1" };
for (const name of Object.keys(env)) if (name.startsWith("CLOUDFLARE_")) delete env[name];

const token = () => randomBytes(24).toString("hex");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const owner = { name: "owner", mark: "alpha", app: token(), mcp: token() }; // user 1: the Worker secrets
const member = { name: "member", mark: "bravo", app: token(), mcp: token() }; // user 2: hashes in users
const DATE = "2031-03-10";

const work = mkdtempSync(join(tmpdir(), "smoke-two-users-"));
const config = join(work, "wrangler.json");
const state = join(work, "state");
writeFileSync(
  config,
  JSON.stringify({
    name: "smoke-two-users",
    main: join(root, "worker", "index.ts"),
    compatibility_date: "2026-09-01",
    durable_objects: { bindings: [{ name: "QUERY_COPY", class_name: "QueryCopy" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["QueryCopy"] }],
    d1_databases: [
      { binding: "DB", database_name: "smoke", database_id: "00000000-0000-0000-0000-000000000000", migrations_dir: join(root, "migrations") },
    ],
  }),
);
writeFileSync(join(work, ".dev.vars"), `APP_TOKEN=${owner.app}\nMCP_TOKEN=${owner.mcp}\n`);

let dev;
let log = "";
process.on("exit", () => {
  // Its own process group, so workerd goes with it.
  try {
    if (dev?.pid) process.kill(-dev.pid, "SIGKILL");
  } catch {
    // the group is gone already
  }
  rmSync(work, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(1));

function check(ok, message) {
  if (ok) return;
  console.error(`two-user smoke test failed: ${message}${log ? `\n--- wrangler dev ---\n${log.slice(-4000)}` : ""}`);
  process.exit(1);
}

function d1(...args) {
  const r = spawnSync(wrangler, ["d1", ...args, "--local", "--config", config, "--persist-to", state], { env, cwd: work, encoding: "utf8", timeout: 120_000 });
  check(r.status === 0, `wrangler d1 ${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

d1("migrations", "apply", "DB");
d1("execute", "DB", "--command", `INSERT INTO users (id, token_hash, mcp_token_hash) VALUES (2, '${sha(member.app)}', '${sha(member.mcp)}')`);

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
dev = spawn(wrangler, ["dev", "--local", "--config", config, "--persist-to", state, "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(await freePort())], {
  env,
  cwd: work,
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
for (const stream of [dev.stdout, dev.stderr]) stream.on("data", (d) => (log = (log + d).slice(-8000)));
dev.on("error", (e) => check(false, `could not start wrangler dev: ${e.message}`));

async function request(path, bearer, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, text: await res.text() };
}

const deadline = Date.now() + 90_000;
for (;;) {
  check(dev.exitCode === null && Date.now() < deadline, "wrangler dev did not start");
  if (await fetch(`${base}/api/setup`, { signal: AbortSignal.timeout(5_000) }).then(() => true, () => false)) break;
  await new Promise((r) => setTimeout(r, 300));
}

async function api(user, path, options) {
  const r = await request(`/api${path}`, user.app, options);
  check(r.status === 200, `${user.name}: ${options?.method ?? "GET"} /api${path} answered ${r.status} ${r.text}`);
  return r.text;
}

async function tool(user, name, args) {
  const r = await request("/mcp", user.mcp, { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
  check(r.status === 200, `${user.name}: ${name} answered ${r.status} ${r.text}`);
  const { result, error } = JSON.parse(r.text);
  check(result && !result.isError, `${user.name}: ${name} failed: ${error?.message ?? result?.content[0].text}`);
  return result.content[0].text;
}

const users = [owner, member];
// The same Idempotency-Key from both: each write must be stored, not replayed from the other's.
for (const user of users) {
  await api(user, "/coach/enabled", { method: "PUT", body: { enabled: true } }); // the connector writes only when on
  await api(user, "/sessions", {
    method: "POST",
    headers: { "Idempotency-Key": "smoke-session" },
    body: { date: DATE, type: "boulder", duration_min: 60, rpe: 5, notes: `${user.mark} from the app` },
  });
  await tool(user, "log_benchmark", { date: DATE, name: `${user.mark} from the connector`, value: "1" });
}

for (const user of users) {
  const other = users.find((u) => u !== user);
  const reads = {
    history: await api(user, `/history?from=${DATE}&to=${DATE}`),
    benchmarks: await api(user, "/benchmarks"),
    export: await api(user, "/export"),
    "get_report sessions": await tool(user, "get_report", { report: "sessions" }),
    "get_report benchmarks": await tool(user, "get_report", { report: "benchmarks" }),
    get_overview: await tool(user, "get_overview", { date: DATE }),
    "query sessions": await tool(user, "query", { sql: "SELECT notes FROM main.sessions" }),
    "query benchmarks": await tool(user, "query", { sql: 'SELECT name FROM "benchmarks"' }),
  };
  for (const [what, text] of Object.entries(reads)) {
    check(text.includes(user.mark), `${user.name}: ${what} is missing their own data`);
    check(!text.includes(other.mark), `${user.name}: ${what} shows the ${other.name}'s data`);
  }
}

const status = async (path, bearer) => (await request(path, bearer, path === "/mcp" ? { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "ping" } } : {})).status;
for (const user of users) {
  check((await status("/mcp", user.app)) === 401, `${user.name}: the connector accepted an app token`);
  check((await status("/api/today?date=" + DATE, user.mcp)) === 401, `${user.name}: the app API accepted a connector token`);
}

// A query that fails while running keeps the day's read budget, on the real runtime too (#229); only its sender's.
const rawQuery = async (user, sql) => {
  const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "query", arguments: { sql } } };
  return JSON.parse((await request("/mcp", user.mcp, { method: "POST", body })).text).result;
};
const overflow = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3) SELECT sum(9223372036854775807) FROM n";
for (const sql of [
  "SELECT nope FROM sessions",
  "SELECT count(count(*)) FROM sessions",
  "SELECT 1, 2 UNION SELECT 1",
  "SELECT notes FROM sessions HAVING 1",
  "SELECT '",
  "SELECT (1, 2)",
  "SELECT notes FROM sessions ORDER BY 7",
  "SELECT * FROM sessions a JOIN sessions b USING (nope)",
  "SELECT row_number() FROM sessions WHERE row_number() OVER () > 0",
]) {
  check((await rawQuery(member, sql)).isError, `did not fail: ${sql}`);
  const next = await rawQuery(member, "SELECT 1");
  check(!next.isError, `a statement that does not compile used up the day: ${sql}: ${next.content[0].text}`);
}
check((await rawQuery(member, overflow)).content[0].text.includes("overflow"), "the overflow query did not fail while running");
check((await rawQuery(member, "SELECT 1")).content[0].text.includes("Daily query limit"), "a failed query was not charged");
check(!(await rawQuery(owner, "SELECT 1")).isError, "one user's read budget stopped the other");

d1("execute", "DB", "--command", "UPDATE users SET active = 0 WHERE id = 2");
check((await status(`/api/today?date=${DATE}`, member.app)) === 401, "a deactivated user's app token still works");
check((await status("/mcp", member.mcp)) === 401, "a deactivated user's connector token still works");
check((await status(`/api/today?date=${DATE}`, owner.app)) === 200, "the other user's app token stopped working");
check((await status("/mcp", owner.mcp)) === 200, "the other user's connector token stopped working");

console.log("two-user smoke test passed: each user saw only their own data, and deactivating one stopped their tokens");
process.exit(0);
