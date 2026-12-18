// #145: extra instances. wrangler and npm are replaced by a fake runner; nothing here reaches Cloudflare.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isOwnerInstance } from "../worker/instance";
import { SHARED_KEYS, checkId, instanceConfig, instanceIds, main, parseJsonc } from "./instances.mjs";

const repo = resolve(fileURLToPath(import.meta.url), "../..");
const baseText = readFileSync(join(repo, "wrangler.jsonc"), "utf8");
const base = parseJsonc(baseText);
const url = (id) => `https://climbing-app-${id}.example-sub.workers.dev`;

let root, databases, calls, lines, failOn, tokenCount;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "instances-"));
  writeFileSync(join(root, "wrangler.jsonc"), baseText);
  databases = [{ name: "climbing", uuid: "owner-db" }];
  calls = [];
  lines = [];
  failOn = () => false;
  tokenCount = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const idOf = (args) => args[args.indexOf("--config") + 1]?.match(/(u[0-9]+)\.wrangler\.json$/)?.[1];

// Answers like wrangler does, including the URL on deploy.
function run(command, args, options) {
  calls.push({ command, args, input: options.input });
  if (failOn(args)) return { status: 1, stdout: `Uploaded ${url(idOf(args))}`, stderr: `boom for owner@example-sub [code: 10001]` };
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
  if (command === "npm") return ok();
  const [a, b] = args;
  if (a === "d1" && b === "list") return ok(JSON.stringify(databases, null, 2));
  if (a === "d1" && b === "create") databases.push({ name: args[2], uuid: `id-${args[2]}` });
  if (a === "d1" && b === "delete") databases = databases.filter((d) => !d.name.endsWith(`-${idOf(args)}`));
  if (a === "d1" && b === "export") writeFileSync(join(root, args[args.indexOf("--output") + 1]), "CREATE TABLE t (x);\n");
  if (a === "deploy") return ok(`Deployed triggers\n  ${url(idOf(args))}\n`);
  return ok();
}

const cli = (argv, { env = {}, ask = async () => null } = {}) =>
  main(argv, {
    root,
    env,
    run,
    ask,
    log: (l) => lines.push(l),
    error: (l) => lines.push(l),
    token: () => `fake-token-${++tokenCount}`,
    now: () => new Date("2026-01-02T03:04:05Z"),
  });

const out = () => lines.join("\n");
const commands = () => calls.map((c) => c.args.slice(0, c.args[0] === "d1" ? (c.args[1] === "migrations" ? 3 : 2) : 1).join(" "));
const changing = () => commands().filter((c) => c !== "d1 list");
const read = (name) => readFileSync(join(root, ".instances", name), "utf8");
const addDatabase = (id) => databases.push({ name: `climbing-${id}`, uuid: `id-${id}` });

describe("#145 ids and config", () => {
  it("#145 accepts only u<number> ids, so nothing else reaches wrangler", async () => {
    expect(checkId("u2")).toBe("u2");
    for (const bad of ["", "u", "2", "U2", "u2 ", "u2;ls", "../u2", "--all", "u2\n", undefined]) {
      expect(() => checkId(bad)).toThrow();
    }
    expect(await cli(["new", "u2;ls"])).toBe(1);
    expect(calls).toEqual([]);
  });

  it("#145 reads wrangler.jsonc, keeping /* inside strings", () => {
    expect(base.name).toBe("climbing-app");
    expect(base.assets.run_worker_first).toContain("/api/*");
    expect(parseJsonc('{"a": "// not a comment", /* b */ "c": [1,],}')).toEqual({ a: "// not a comment", c: [1] });
  });

  it("#145 gives an instance its own Worker and database, and nothing of the owner's", () => {
    const config = instanceConfig(base, "u2", "id-u2");
    expect(config.name).toBe("climbing-app-u2");
    expect(config.vars).toEqual({ INSTANCE_ID: "u2" });
    expect(config.d1_databases).toEqual([
      { binding: "DB", database_name: "climbing-u2", database_id: "id-u2", migrations_dir: "../migrations" },
    ]);
    expect(config.main).toBe("../worker/index.ts");
    // #146: feedback goes to the owner's Worker through one named entrypoint; the instance's identity is configuration.
    expect(config.services).toEqual([
      { binding: "FEEDBACK", service: "climbing-app", entrypoint: "FeedbackBridge", props: { instance: "u2", name: "User 2" } },
    ]);
    expect(config.assets).toEqual({ ...base.assets, directory: "../dist" });
    const text = JSON.stringify(config);
    expect(text).not.toContain("GITHUB");
    expect(text).not.toContain(base.d1_databases[0].database_id);
  });

  it("#145 decides for every key of wrangler.jsonc whether instances get it", () => {
    // A new key fails here: add it to SHARED_KEYS or instanceConfig, or to the owner-only list below.
    const handled = [...SHARED_KEYS, "name", "main", "assets", "vars", "d1_databases"];
    expect(Object.keys(base).filter((k) => !handled.includes(k) && k !== "$schema")).toEqual([]);
  });

  it("#145 finds instances by database name, ignoring the owner's and unrelated ones", () => {
    const names = ["climbing", "climbing-u10", "climbing-u2", "climbing-staging", "other-u3", "climbing-u4-old"];
    expect(instanceIds(base, names.map((name) => ({ name })))).toEqual(["u2", "u10"]);
  });

  it("#145 tells the owner's deployment from an added one", () => {
    expect(isOwnerInstance({})).toBe(true);
    expect(isOwnerInstance({ INSTANCE_ID: "u2" })).toBe(false);
  });

  it("#145 git ignores token files, exports and generated configs", () => {
    const paths = [".instances/u2.tokens", ".instances/u2.wrangler.json", ".instances/exports/u2.sql"];
    const ignored = execFileSync("git", ["check-ignore", ...paths], { cwd: repo, encoding: "utf8" });
    expect(ignored.trim().split("\n")).toEqual(paths);
  });
});

describe("#145 new", () => {
  it("#145 creates, migrates, deploys, uploads tokens and prints the setup link", async () => {
    expect(await cli(["new", "u2"])).toBe(0);
    expect(changing()).toEqual(["run", "d1 create", "d1 migrations apply", "deploy", "secret", "secret"]);
    expect(calls.find((c) => c.args[1] === "create").args).toEqual(["d1", "create", "climbing-u2", "--update-config=false"]);
    const secrets = calls.filter((c) => c.args[0] === "secret");
    expect(secrets.map((c) => [c.args[2], c.input])).toEqual([["APP_TOKEN", "fake-token-1"], ["MCP_TOKEN", "fake-token-2"]]);
    // Tokens go on stdin, never in the arguments.
    expect(calls.flatMap((c) => c.args).join(" ")).not.toContain("fake-token");
    expect(out()).toContain(`${url("u2")}/#setup=fake-token-1`);
    expect(out()).toContain(`${url("u2")}/mcp/fake-token-2`);
    expect(read("u2.tokens")).toBe(`APP_TOKEN=fake-token-1\nMCP_TOKEN=fake-token-2\nURL=${url("u2")}\n`);
    expect(existsSync(join(root, ".instances/u2.tokens.tmp"))).toBe(false);
    expect(statSync(join(root, ".instances/u2.tokens")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(read("u2.wrangler.json")).d1_databases[0].database_id).toBe("id-climbing-u2");
    // The owner's config is left alone.
    expect(readFileSync(join(root, "wrangler.jsonc"), "utf8")).toBe(baseText);
  });

  it("#145 refuses an existing database or token file without changing anything", async () => {
    addDatabase("u2");
    expect(await cli(["new", "u2"])).toBe(1);
    expect(changing()).toEqual([]);

    await cli(["new", "u3"]);
    const tokens = read("u3.tokens");
    databases = databases.filter((d) => d.name !== "climbing-u3");
    calls = [];
    expect(await cli(["new", "u3"])).toBe(1);
    expect(changing()).toEqual([]);
    expect(read("u3.tokens")).toBe(tokens);
  });

  it("#145 --resume finishes a half-done setup with the same tokens and database", async () => {
    failOn = (args) => args[0] === "deploy";
    expect(await cli(["new", "u2"])).toBe(1);
    expect(out()).toContain("--resume");
    failOn = () => false;
    calls = [];
    expect(await cli(["new", "u2", "--resume"])).toBe(0);
    expect(changing()).toEqual(["run", "d1 migrations apply", "deploy", "secret", "secret"]);
    expect(calls.filter((c) => c.args[0] === "secret").map((c) => c.input)).toEqual(["fake-token-1", "fake-token-2"]);
    expect(tokenCount).toBe(2);
  });

  it("#145 --resume never makes new tokens for an existing instance", async () => {
    addDatabase("u2");
    expect(await cli(["new", "u2", "--resume"])).toBe(1);
    expect(changing()).toEqual([]);
    expect(tokenCount).toBe(0);
  });

  it("#145 creates nothing when the build fails", async () => {
    failOn = (args) => args[1] === "build";
    expect(await cli(["new", "u2"])).toBe(1);
    expect(changing()).toEqual(["run"]);
    expect(existsSync(join(root, ".instances/u2.tokens"))).toBe(false);
  });

  it("#145 does not run in CI", async () => {
    for (const command of ["new", "export", "remove"]) {
      expect(await cli([command, "u2"], { env: { GITHUB_ACTIONS: "true" } })).toBe(1);
    }
    expect(calls).toEqual([]);
  });
});

describe("#145 deploy outside CI", () => {
  it("#145 builds before it migrates or deploys", async () => {
    addDatabase("u2");
    expect(await cli(["deploy", "u2"])).toBe(0);
    expect(changing()).toEqual(["run", "d1 migrations apply", "deploy"]);
    expect(calls.find((c) => c.command === "npm").args).toEqual(["run", "build"]);
  });

  it("#145 changes nothing when the build fails", async () => {
    addDatabase("u2");
    failOn = (args) => args[1] === "build";
    expect(await cli(["deploy", "--all"])).toBe(1);
    expect(changing()).toEqual(["run"]);
  });
});

describe("#145 deploy in CI", () => {
  const env = { CI: "true", DEPLOYED_COMMIT_EPOCH: "1700000000" };

  it("#145 migrates and deploys every instance, and never the owner's", async () => {
    addDatabase("u3");
    addDatabase("u2");
    expect(await cli(["deploy", "--all"], { env })).toBe(0);
    expect(changing()).toEqual(["d1 migrations apply", "deploy", "d1 migrations apply", "deploy"]);
    expect(calls.filter((c) => c.args[0] === "deploy").map((c) => c.args.slice(1))).toEqual(
      ["u2", "u3"].map((id) => ["--config", `.instances/${id}.wrangler.json`, "--var", "DEPLOYED_COMMIT_EPOCH:1700000000"]),
    );
    expect(out()).toBe("Instance u2: deployed.\nInstance u3: deployed.");
  });

  it("#145 skips cleanly with no instances", async () => {
    expect(await cli(["deploy", "--all"], { env })).toBe(0);
    expect(changing()).toEqual([]);
    expect(out()).toContain("No instances");
    expect(existsSync(join(root, ".instances"))).toBe(false);
  });

  it("#145 names the instance that failed, deploys the rest and prints none of wrangler's output", async () => {
    addDatabase("u2");
    addDatabase("u3");
    failOn = (args) => args[0] === "deploy" && idOf(args) === "u2";
    expect(await cli(["deploy", "--all"], { env })).toBe(1);
    expect(out()).toContain("::error::Instance u2: deploy failed (exit 1, Cloudflare error 10001)");
    expect(out()).toContain("Instance u3: deployed.");
    expect(out()).not.toMatch(/workers\.dev|example-sub|owner@|id-u/);
  });

  it("#145 does not deploy an instance whose migration failed", async () => {
    addDatabase("u2");
    failOn = (args) => args[1] === "migrations";
    expect(await cli(["deploy", "u2"], { env })).toBe(1);
    expect(out()).toContain("Instance u2: migrate failed");
    expect(commands()).not.toContain("deploy");
  });

  it("#145 prints nothing from a failed or unreadable database list", async () => {
    failOn = (args) => args[1] === "list";
    expect(await cli(["deploy", "--all"], { env })).toBe(1);
    expect(out()).toContain("::error::Listing D1 databases failed");
    expect(out()).not.toMatch(/workers\.dev|owner@/);
    failOn = () => false;
    databases = { toString: () => "" };
    databases.toJSON = () => "not a list, owner@example-sub";
    lines = [];
    expect(await cli(["deploy", "--all"], { env })).toBe(1);
    expect(out()).not.toContain("owner@");
  });
});

describe("#145 CI step", () => {
  const workflow = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");
  const step = workflow.split("- name: Migrate and deploy instances\n")[1].split(/\n\n/)[0];
  const script = step.split("run: |\n")[1];
  const command = "npm run instance:deploy -- --all";

  // Runs the step's shell as GitHub does (bash -e), with the deploy command swapped for a stand-in.
  const runStep = (status) => {
    expect(script).toContain(command);
    const fake = `fake() { echo "see https://name.example-sub.workers.dev" >&2; return ${status}; }\n`;
    const body = fake + script.replace(command, "fake");
    expect(body).not.toContain("npm");
    return spawnSync("bash", ["-e", "-c", body], { encoding: "utf8" });
  };

  it("#145 masks Worker addresses, on stderr too", () => {
    const result = runStep(0);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("see https://[address hidden]\n");
    expect(result.stderr).toBe("");
  });

  it("#145 fails when an instance fails, although the output is piped", () => {
    expect(runStep(1).status).toBe(1);
  });
});

describe("#145 export and remove", () => {
  beforeEach(async () => {
    await cli(["new", "u2"]);
    calls = [];
    lines = [];
  });
  const exports = () => readdirSync(join(root, ".instances/exports"));

  it("#145 exports to a file only the owner can read", async () => {
    expect(await cli(["export", "u2"])).toBe(0);
    expect(exports()).toEqual(["u2-2026-01-02T03-04-05-000Z.sql"]);
    expect(statSync(join(root, ".instances/exports", exports()[0])).mode & 0o777).toBe(0o600);
  });

  it("#145 removes only after an export and a typed confirmation", async () => {
    expect(await cli(["remove", "u2"], { ask: async () => "u2" })).toBe(0);
    expect(changing()).toEqual(["d1 export", "d1 execute", "delete", "d1 delete"]);
    // #146: the owner's database (no --config), only that instance's feedback.
    const clear = calls.find((c) => c.args[1] === "execute").args;
    expect(clear).not.toContain("--config");
    expect(clear[clear.indexOf("--command") + 1]).toBe("DELETE FROM app_feedback WHERE source_instance = 'u2'");
    expect(calls.find((c) => c.args[0] === "delete").args).toContain("climbing-app-u2");
    expect(databases.map((d) => d.name)).toEqual(["climbing"]);
    expect(existsSync(join(root, ".instances/u2.tokens"))).toBe(false);
    expect(exports()).toHaveLength(1);
  });

  it("#145 deletes nothing without the confirmation", async () => {
    for (const options of [{}, { ask: async () => "y" }]) {
      calls = [];
      rmSync(join(root, ".instances/exports"), { recursive: true, force: true });
      expect(await cli(["remove", "u2"], options)).toBe(1);
      expect(changing()).toEqual(["d1 export"]);
    }
    expect(await cli(["remove", "u2", "--confirm", "u3"])).toBe(1);
    expect(commands()).not.toContain("delete");
    expect(commands()).not.toContain("d1 execute");
    expect(databases).toHaveLength(2);
  });

  it("#145 deletes nothing when the export fails", async () => {
    failOn = (args) => args[1] === "export";
    expect(await cli(["remove", "u2", "--confirm", "u2"])).toBe(1);
    expect(changing()).toEqual(["d1 export"]);
    expect(existsSync(join(root, ".instances/u2.tokens"))).toBe(true);
  });

  it("#145 refuses to remove what is not an instance", async () => {
    expect(await cli(["remove", "u9", "--confirm", "u9"])).toBe(1);
    expect(changing()).toEqual([]);
  });
});
