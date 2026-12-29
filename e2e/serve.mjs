// Starts the app for the browser tests: a LOCAL worker (workerd on this machine) with a fresh local D1 database.
// Run by Playwright's webServer. Never touches Cloudflare: --local on every wrangler call, the Cloudflare
// credentials are removed from the environment, and e2e/wrangler.jsonc has no remote bindings.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_TOKEN, MCP_TOKEN, MEMBER_APP_TOKEN, PORT } from "./env.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const state = join(here, ".state"); // local D1 file; git-ignored, wiped on every start
const config = join(here, "wrangler.jsonc");
const wrangler = join(here, "..", "node_modules", ".bin", "wrangler");

// Both wrangler calls get this environment without any CLOUDFLARE_* variable (API token, account id), and run
// with e2e/ as the working directory, so wrangler cannot pick up the repo root's config or .dev.vars.
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CI: "1" };
for (const name of Object.keys(env)) if (name.startsWith("CLOUDFLARE_")) delete env[name];

rmSync(state, { recursive: true, force: true });
mkdirSync(state, { recursive: true });
// Next to the e2e config, not the repo root, so it can never replace a developer's own .dev.vars.
writeFileSync(join(here, ".dev.vars"), `APP_TOKEN=${APP_TOKEN}\nMCP_TOKEN=${MCP_TOKEN}\n`);

const migrate = spawnSync(wrangler, ["d1", "migrations", "apply", "DB", "--local", "--config", config, "--persist-to", state], {
  env,
  cwd: here,
  stdio: "inherit",
});
if (migrate.status !== 0) process.exit(migrate.status ?? 1);

// The member, as scripts/users.mjs adds one: only the token's hash is stored.
const hash = createHash("sha256").update(MEMBER_APP_TOKEN).digest("hex");
const member = spawnSync(
  wrangler,
  ["d1", "execute", "DB", "--local", "--config", config, "--persist-to", state, "--command", `INSERT INTO users (id, token_hash) VALUES (2, '${hash}')`],
  { env, cwd: here, stdio: "inherit" },
);
if (member.status !== 0) process.exit(member.status ?? 1);

const dev = spawn(wrangler, ["dev", "--local", "--config", config, "--persist-to", state, "--ip", "127.0.0.1", "--port", String(PORT)], {
  env,
  cwd: here,
  stdio: "inherit",
});
dev.on("error", (error) => {
  console.error(`Could not start wrangler dev: ${error.message}`);
  process.exit(1);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => dev.kill(signal));
dev.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
