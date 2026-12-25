// Extra copies of the app for other people, one Worker and one D1 database each (#145). Runbook:
// docs/instances.md.
//
//   new <id> [--resume]        create the database, deploy the Worker, upload new tokens, print the setup link
//   deploy <id> | --all        migrate and deploy existing instances (CI runs --all; elsewhere it builds first)
//   export <id>                download the database as SQL
//   remove <id> [--confirm id] export, then delete the Worker and the database
//
// Which instances exist is read from the Cloudflare account: every D1 database named "<base>-u<number>".
// Nothing about an instance is committed; its config and tokens live in the git-ignored .instances/.
//
// CI logs are public and wrangler prints the deployment URL, so in CI none of wrangler's output is shown:
// only the instance id, the step, the exit code and Cloudflare's numeric error codes.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const USAGE = `Usage:
  npm run instance:new -- <id> [--resume]
  npm run instance:deploy -- <id> | --all
  npm run instance:export -- <id>
  npm run instance:remove -- <id> [--confirm <id>]
<id> is "u" and a number, e.g. u2. See docs/instances.md.`;

const DIR = ".instances";

// An expected failure: the message is safe to print anywhere.
class Failure extends Error {}

export function checkId(id) {
  if (typeof id !== "string" || !/^u[0-9]+$/.test(id)) throw new Failure('The instance id must be "u" and a number, e.g. u2.');
  return id;
}

// JSON with comments and trailing commas, leaving strings (which contain "/*") alone.
export function parseJsonc(text) {
  const string = /("(?:\\.|[^"\\])*")/.source;
  const noComments = text.replace(new RegExp(`${string}|//[^\\n]*|/\\*[\\s\\S]*?\\*/`, "g"), (_, s) => s ?? "");
  return JSON.parse(noComments.replace(new RegExp(`${string}|,(?=\\s*[}\\]])`, "g"), (_, s) => s ?? ""));
}

export function instanceNames(base, id) {
  checkId(id);
  return { worker: `${base.name}-${id}`, database: `${base.d1_databases[0].database_name}-${id}` };
}

export function instanceIds(base, databases) {
  const prefix = `${base.d1_databases[0].database_name}-`;
  return databases
    .filter((d) => d.name.startsWith(prefix) && /^u[0-9]+$/.test(d.name.slice(prefix.length)))
    .map((d) => d.name.slice(prefix.length))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

// Top-level keys of wrangler.jsonc that an instance shares with the owner's Worker. An allow-list, so that
// nothing of the owner's (GITHUB_REPO, the database id) reaches an instance by default.
export const SHARED_KEYS = [
  "compatibility_date",
  "compatibility_flags",
  "workers_dev",
  "preview_urls",
  "observability",
  // The query tool's Durable Object (#229). Each instance Worker has its own class and storage.
  "durable_objects",
  "migrations",
];

// The wrangler config of one instance. It lives in .instances/, so paths go one level up.
export function instanceConfig(base, id, databaseId) {
  const { worker, database } = instanceNames(base, id);
  const up = (path) => `../${path.replace(/^\.\//, "")}`;
  const d1 = base.d1_databases[0];
  return {
    name: worker,
    main: up(base.main),
    ...Object.fromEntries(SHARED_KEYS.filter((k) => k in base).map((k) => [k, base[k]])),
    assets: { ...base.assets, directory: up(base.assets.directory) },
    vars: { INSTANCE_ID: id },
    // The owner's feedback (#146): a service binding to the owner's Worker, which exposes only feedback operations.
    // Who the instance is comes from here, never from the app.
    services: [{ binding: "FEEDBACK", service: base.name, entrypoint: "FeedbackBridge", props: { instance: id, name: `User ${id.slice(1)}` } }],
    d1_databases: [{ binding: d1.binding, database_name: database, database_id: databaseId, migrations_dir: up(d1.migrations_dir) }],
  };
}

function context(deps) {
  const base = parseJsonc(readFileSync(join(deps.root, "wrangler.jsonc"), "utf8"));
  const inCI = Boolean(deps.env.CI || deps.env.GITHUB_ACTIONS);

  // Runs a command without a shell and returns its stdout. On failure, the output is shown only outside CI.
  function exec(step, command, args, options = {}) {
    const result = deps.run(command, args, options);
    if (result.status === 0) return result.stdout;
    const output = `${result.stdout}\n${result.stderr}`;
    const codes = [...new Set([...output.matchAll(/\[code: (\d+)\]/g)].map((m) => m[1]))];
    if (!inCI) deps.error(output.trim());
    const failure = new Failure(
      `${step} failed (exit ${result.status}${codes.length ? `, Cloudflare error ${codes.join(", ")}` : ""})`,
    );
    failure.output = output;
    throw failure;
  }
  const wrangler = (step, args, options) => exec(step, "wrangler", args, options);

  function databases() {
    const out = wrangler("Listing D1 databases", ["d1", "list", "--json"]);
    try {
      return JSON.parse(out.slice(out.search(/^\[/m)));
    } catch {
      // The parser's own message would quote the output.
      throw new Failure("Listing D1 databases returned something that is not JSON");
    }
  }

  const path = (name) => join(deps.root, DIR, name);
  const ensureDir = (name = "") => mkdirSync(path(name), { recursive: true, mode: 0o700 });
  const configFile = (id) => `${DIR}/${id}.wrangler.json`;

  function writeConfig(id, databaseId) {
    ensureDir();
    writeFileSync(path(`${id}.wrangler.json`), `${JSON.stringify(instanceConfig(base, id, databaseId), null, 2)}\n`);
    return configFile(id);
  }

  function migrateAndDeploy(id, databaseId) {
    const config = writeConfig(id, databaseId);
    wrangler("migrate", ["d1", "migrations", "apply", "DB", "--remote", "--config", config]);
    const epoch = deps.env.DEPLOYED_COMMIT_EPOCH;
    const vars = /^[0-9]+$/.test(epoch ?? "") ? ["--var", `DEPLOYED_COMMIT_EPOCH:${epoch}`] : [];
    return wrangler("deploy", ["deploy", "--config", config, ...vars]);
  }

  function find(id) {
    const { database } = instanceNames(base, id);
    return databases().find((d) => d.name === database);
  }

  function existing(id) {
    const db = find(id);
    if (!db) throw new Failure(`There is no database ${instanceNames(base, id).database} in this Cloudflare account.`);
    return db;
  }

  function exportDatabase(id, db) {
    const config = writeConfig(id, db.uuid);
    ensureDir("exports");
    const stamp = deps.now().toISOString().replace(/[:.]/g, "-");
    const file = `${DIR}/exports/${id}-${stamp}.sql`;
    // Created first, so that wrangler writes into a file only the owner can read.
    writeFileSync(join(deps.root, file), "", { mode: 0o600, flag: "wx" });
    wrangler("export", ["d1", "export", "DB", "--remote", "--config", config, "--output", file]);
    if (!statSync(join(deps.root, file)).size) throw new Failure(`The export ${file} is empty`);
    return file;
  }

  return { base, inCI, exec, wrangler, databases, path, ensureDir, writeConfig, migrateAndDeploy, find, existing, exportDatabase };
}

function readTokens(file) {
  const entries = Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  if (!entries.APP_TOKEN || !entries.MCP_TOKEN) throw new Failure(`${file} does not hold APP_TOKEN and MCP_TOKEN`);
  return entries;
}

const tokensText = (tokens) => Object.entries(tokens).map(([k, v]) => `${k}=${v}\n`).join("");

function newInstance(ctx, deps, id, resume) {
  const tokenFile = ctx.path(`${id}.tokens`);
  let db = ctx.find(id);
  if (!resume && (db || existsSync(tokenFile))) {
    throw new Failure(
      `${id} already exists (${db ? "it has a database" : `${DIR}/${id}.tokens is there`}). Nothing was changed. ` +
        `To finish a setup that stopped halfway, run it again with --resume.`,
    );
  }
  if (resume && !existsSync(tokenFile)) {
    throw new Failure(
      `--resume needs ${DIR}/${id}.tokens, which is not there. Nothing was changed. See "Lost tokens" in docs/instances.md.`,
    );
  }

  // Built before anything is created, so a broken build leaves nothing behind.
  ctx.exec("build", "npm", ["run", "build"]);

  if (!resume) {
    ctx.ensureDir();
    // "wx": never replaces an existing token file.
    writeFileSync(tokenFile, tokensText({ APP_TOKEN: deps.token(), MCP_TOKEN: deps.token() }), { mode: 0o600, flag: "wx" });
  }
  chmodSync(tokenFile, 0o600);
  const { URL: _old, ...tokens } = readTokens(tokenFile);

  try {
    if (!db) {
      ctx.wrangler("create database", ["d1", "create", ctx.base.d1_databases[0].database_name + `-${id}`, "--update-config=false"]);
      db = ctx.existing(id);
    }
    // Deployed before the secrets: until they are set, the Worker refuses every request.
    const output = ctx.migrateAndDeploy(id, db.uuid);
    const config = `${DIR}/${id}.wrangler.json`;
    for (const name of ["APP_TOKEN", "MCP_TOKEN"]) {
      ctx.wrangler(`upload ${name}`, ["secret", "put", name, "--config", config], { input: tokens[name] });
    }

    const url = output.match(new RegExp(`https://${instanceNames(ctx.base, id).worker}\\.[a-z0-9-]+\\.workers\\.dev`, "i"))?.[0];
    // Replaced by rename, never rewritten in place: the tokens cannot be read back from Cloudflare.
    if (url) {
      writeFileSync(`${tokenFile}.tmp`, tokensText({ ...tokens, URL: url }), { mode: 0o600, flush: true });
      renameSync(`${tokenFile}.tmp`, tokenFile);
    }
    const host = url ?? `https://${instanceNames(ctx.base, id).worker}.<your-subdomain>.workers.dev`;
    deps.log(`${id} is deployed. These links contain its tokens: send them privately, never paste them anywhere public.`);
    deps.log(`Setup link:       ${host}/#setup=${tokens.APP_TOKEN}`);
    deps.log(`Claude connector: ${host}/mcp/${tokens.MCP_TOKEN}`);
    deps.log("The connector works once Claude coach is switched on in the app (More → Profile & settings).");
    deps.log(`Tokens are saved in ${DIR}/${id}.tokens.`);
  } catch (e) {
    if (e instanceof Failure) e.message += `\nNothing is lost. Fix the problem, then: npm run instance:new -- ${id} --resume`;
    throw e;
  }
}

function deploy(ctx, deps, target) {
  const all = target === "--all";
  if (!all) checkId(target);
  const databases = ctx.databases();
  const ids = all ? instanceIds(ctx.base, databases) : [target];
  if (!ids.length) {
    deps.log("No instances; nothing to do.");
    return 0;
  }
  // CI has built already. Anywhere else dist/ may be missing or left over from other code.
  if (!ctx.inCI) ctx.exec("build", "npm", ["run", "build"]);
  const failed = [];
  for (const id of ids) {
    try {
      const db = databases.find((d) => d.name === instanceNames(ctx.base, id).database);
      if (!db) throw new Failure("it has no database in this Cloudflare account");
      ctx.migrateAndDeploy(id, db.uuid);
      deps.log(`Instance ${id}: deployed.`);
    } catch (e) {
      // One broken instance must not stop the others.
      failed.push(id);
      const reason = e instanceof Failure ? e.message : ctx.inCI ? "unexpected error" : String(e);
      deps.error(`${ctx.inCI ? "::error::" : ""}Instance ${id}: ${reason}`);
    }
  }
  if (failed.length) deps.error(`Failed: ${failed.join(", ")}. To see why, deploy from an up-to-date main: npm run instance:deploy -- <id>`);
  return failed.length ? 1 : 0;
}

async function remove(ctx, deps, id, confirmed) {
  const db = ctx.existing(id);
  const { worker, database } = instanceNames(ctx.base, id);
  const file = ctx.exportDatabase(id, db);
  deps.log(`Exported ${database} to ${file}.`);
  const answer =
    confirmed ?? (await deps.ask(`This deletes the Worker ${worker} and the database ${database} for good. Type ${id} to go on: `));
  if (answer !== id) throw new Failure(`Not confirmed: nothing was deleted. The export is in ${file}.`);

  // Its feedback lives in the owner's database (#146). Cleared first, so that a later instance with the same id
  // cannot see or change it. The id was checked by checkId, so it holds only "u" and digits. No --config: the owner's.
  ctx.wrangler("delete its feedback from the owner's database", [
    "d1", "execute", "DB", "--remote", "--command", `DELETE FROM app_feedback WHERE source_instance = '${id}'`,
  ]);

  // The Worker first: while the database exists, a second run can finish the job.
  const config = `${DIR}/${id}.wrangler.json`;
  try {
    ctx.wrangler("delete Worker", ["delete", "--name", worker, "--config", config]);
  } catch (e) {
    if (!/\[code: (10007|10090)\]|does not exist/i.test(e.output ?? "")) throw e;
  }
  ctx.wrangler("delete database", ["d1", "delete", "DB", "--config", config, "--skip-confirmation"]);
  rmSync(ctx.path(`${id}.tokens`), { force: true });
  rmSync(ctx.path(`${id}.wrangler.json`), { force: true });
  deps.log(`${id} is removed. The export stays in ${file}; delete it when you no longer need it.`);
}

// Returns the exit code. `deps` is everything that reaches outside, so tests can replace it.
export async function main(argv, deps) {
  try {
    const [command, target, ...rest] = argv;
    const ctx = context(deps);
    const only = (ok) => {
      if (!ok) throw new Failure(USAGE);
    };
    if (command === "deploy") {
      only(target && !rest.length);
      return deploy(ctx, deps, target);
    }
    only(["new", "export", "remove"].includes(command) && target);
    // Their output holds links and file names meant for the owner's terminal only.
    if (ctx.inCI) throw new Failure(`"${command}" does not run in CI: its logs are public.`);
    checkId(target);
    if (command === "new") {
      only(!rest.length || (rest.length === 1 && rest[0] === "--resume"));
      newInstance(ctx, deps, target, rest.length === 1);
    } else if (command === "export") {
      only(!rest.length);
      deps.log(`Exported to ${ctx.exportDatabase(target, ctx.existing(target))}.`);
    } else {
      only(!rest.length || (rest.length === 2 && rest[0] === "--confirm"));
      await remove(ctx, deps, target, rest[1]);
    }
    return 0;
  } catch (e) {
    if (!(e instanceof Failure) && (deps.env.CI || deps.env.GITHUB_ACTIONS)) deps.error("::error::Unexpected error in scripts/instances.mjs");
    else if (e instanceof Failure) deps.error(`${deps.env.CI || deps.env.GITHUB_ACTIONS ? "::error::" : ""}${e.message}`);
    else deps.error(String(e?.stack ?? e));
    return 1;
  }
}

function realDeps() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return {
    root,
    env: process.env,
    run(command, args, { input } = {}) {
      // wrangler through node, from node_modules: no shell, so no argument is ever interpreted.
      const [file, argv] =
        command === "wrangler" ? [process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), ...args]] : [command, args];
      const result = spawnSync(file, argv, { cwd: root, input: input ?? "", encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr || String(result.error ?? "") };
    },
    log: (line) => console.log(line),
    error: (line) => console.error(line),
    token: () => randomBytes(24).toString("hex"),
    now: () => new Date(),
    async ask(question) {
      if (!process.stdin.isTTY) return null;
      const readline = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return (await readline.question(question)).trim();
      } finally {
        readline.close();
      }
    },
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Tokens, configs and exports, including the files wrangler writes, are for the owner only.
  process.umask(0o077);
  process.exitCode = await main(process.argv.slice(2), realDeps());
}
