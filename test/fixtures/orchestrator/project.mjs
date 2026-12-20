/**
 * The project, the builder and the command line the `orchestrator-run*.test.mjs` files share. They are several files because
 * Node runs the tests of one file one after the other: a slow file is as long as the suite. New tests go into the file of
 * their topic; one that passes 30 seconds is split.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ORCHESTRATOR_CONFIG } from "../../../.claude/orchestrator/config.ts";
import { drive, readProfile, startRun } from "../../../.claude/orchestrator/driver.ts";
import { git } from "../../../.claude/orchestrator/git.ts";
import { openStore } from "../../../.claude/orchestrator/store.ts";
import { commit, createFakeHarness, implemented, ok } from "./fake-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");
const opencodeFixture = resolve(here, "opencode-server.mjs");
export const claudeFixture = resolve(here, "claude");
export const NOW = new Date(2026, 11, 15, 10, 0, 0);
export const RUN = "2026-12-15";
export const BRANCH = `staffellauf/${RUN}`;

// --------------------------------------------------------------------------
// The project: stories of the fast lane, a check the builder has to satisfy, a real verify.ts
// --------------------------------------------------------------------------
export const write = (dir, path, content) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
};
export const sh = (dir, ...args) => {
  const r = git(dir, ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args]);
  assert.ok(r.ok, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

export const storyFile = (id, slug, { risk = "low", dependsOn = [], feature = null } = {}) =>
  [
    "---", `id: ${id}`, `title: ${slug.replace(/-/g, " ")}`, "type: chore", "priority: should", "status: ready", `risk: ${risk}`,
    ...(dependsOn.length ? [`depends_on: [${dependsOn.join(", ")}]`] : []),
    ...(feature ? [`feature: ${feature}`] : []),
    "---", "", "## Task", "Keep the order module tidy.", "", "## Acceptance Criteria", "", "- [ ] The helper is extracted", "- [ ] The notes are updated", "",
  ].join("\n");

/**
 * A check that is red until `ok.txt` exists – what a failing test is for the gates. `check: true` is red only once the
 * story's work (`src/helper.ts`) is there, so the base is green; `check: "base"` is red on the base as well.
 */
export const CHECK = (always) => `import { existsSync } from "node:fs";\nif (${always ? "" : 'existsSync("src/helper.ts") && '}!existsSync("ok.txt")) { console.error("check: ok.txt is missing"); process.exit(1); }\n`;

export function project({ stories = [["ST-001", "extract-helper", {}]], check = false, limits = {}, commands = null, files = {}, setup = [] } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "kataster-run-"));
  const dir = join(scratch, "shop");
  mkdirSync(dir);
  write(dir, "package.json", JSON.stringify({ name: "shop" }));
  write(dir, "src/order.ts", "export const order = 1;\n");
  write(dir, "src/shared.ts", "export const shared = 1;\n");
  if (check) write(dir, "scripts/check.mjs", CHECK(check === "base"));
  for (const [path, content] of Object.entries(files)) write(dir, path, content);
  for (const [id, slug, opts] of stories) write(dir, `docs/stories/${id}-${slug}.md`, storyFile(id, slug, opts));
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  const file = join(dir, ".claude", "project.json");
  const profile = JSON.parse(readFileSync(file, "utf8"));
  if (check) profile.commands = { ...profile.commands, test: "node scripts/check.mjs" };
  if (commands) profile.commands = { ...profile.commands, ...commands };
  // `setup: null` leaves the block out: the worktrees then run `commands.install`.
  if (setup !== null) profile.orchestrator = { worktree: { setup } };
  writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`);
  write(dir, ".gitignore", `${readFileSync(join(dir, ".gitignore"), "utf8")}\nseen\nnode_modules/\n`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.test");
  sh(dir, "config", "user.name", "T");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  const loaded = readProfile(dir);
  const config = {
    ...structuredClone(DEFAULT_ORCHESTRATOR_CONFIG),
    worktree: { ...DEFAULT_ORCHESTRATOR_CONFIG.worktree, setup },
  };
  config.limits = { ...config.limits, ...limits };
  return { scratch, dir, profile: loaded, config, worktrees: join(scratch, ".shop-worktrees", RUN) };
}

/** What the main checkout looks like: where HEAD is, what is staged, what is changed, what is on disk. */
export const checkout = (dir) => ({
  head: sh(dir, "rev-parse", "HEAD"),
  branch: sh(dir, "symbolic-ref", "HEAD"),
  index: sh(dir, "ls-files", "-s"),
  status: sh(dir, "status", "--porcelain"),
  story: readFileSync(join(dir, "docs/stories/ST-001-extract-helper.md"), "utf8"),
});

/** Starts a run like `main.ts` does and drives it with the fake harness – or with `adapter`, a real one on a fake program. */
export async function launch(p, script, { only = null, signal = new AbortController().signal, drain, overrides, adapter: given, onSay, sleep, now, baseBranch } = {}) {
  const started = startRun({ root: p.dir, config: p.config, profile: p.profile, now: NOW, only, overrides, ...(baseBranch === undefined ? {} : { baseBranch }) });
  assert.ok(started.ok, started.detail);
  const store = openStore(p.dir, started.state.run);
  store.create(started.state);
  const adapter = given ?? createFakeHarness(script);
  const lines = [];
  let t = NOW.getTime();
  const result = await drive(started.state, { adapter, store, config: p.config, root: p.dir, now: now ?? (() => new Date((t += 1000))), signal, drain, sleep, say: (l) => {
    lines.push(l);
    onSay?.(l);
  } });
  return { result, store, adapter, lines, state: store.read(), integration: started.state.integrationWorktree, branch: started.state.integrationBranch };
}

/** A builder that does the story: a source file, then the boxes ticked, each its own commit. */
export const builds = (over = {}, { extra = [] } = {}) => (request) => {
  commit(request.cwd, "src/helper.ts", "export const helper = () => 1;\n", "ST-001: extract the helper");
  for (const [path, content] of extra) commit(request.cwd, path, content, `ST-001: ${path}`);
  const file = join(request.cwd, "docs/stories/ST-001-extract-helper.md");
  commit(request.cwd, "docs/stories/ST-001-extract-helper.md", readFileSync(file, "utf8").replaceAll("- [ ]", "- [x]"), "ST-001: tick the criteria");
  return ok(implemented({
    criteria: [
      { criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" },
      { criterion: "The notes are updated", kind: "note", ref: "the story has no notes to update" },
    ],
    ...over,
  }), { session: "ses_b" });
};

export const subjects = (dir, ref) => sh(dir, "log", "--topo-order", "--format=%s", ref).split("\n");

/** The entries of the base check in the run's log. */
export const baseLog = (r) => readFileSync(join(r.store.dir, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === "base-verify");

/** An `opencode` and a `claude` on the PATH that are the fake programs of the adapter tests, and a `gh` that refuses. */
export function fakeOpencode(scratch) {
  const bin = join(scratch, "bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, fixture] of [["opencode", opencodeFixture], ["claude", claudeFixture]]) {
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`);
    chmodSync(file, 0o755);
  }
  // No test may reach the real `gh` through the CLI: a call stops with a message and a code no one mistakes.
  const gh = join(bin, "gh");
  writeFileSync(gh, '#!/bin/sh\necho "a test called gh – the finish must not open a pull request here" >&2\nexit 99\n');
  chmodSync(gh, 0o755);
  return bin;
}

/** `kataster <command> <args>`; `command` is `run` for the alias of `staffellauf`. */
export function run(p, args, env = {}, command = "staffellauf") {
  // A test must not be stopped by the session that runs it (E5); the ones that mean it set the variable themselves.
  const base = { ...process.env, PATH: `${fakeOpencode(p.scratch)}${delimiter}${process.env.PATH}` };
  delete base.CLAUDECODE;
  delete base.OPENCODE;
  Object.assign(base, env);
  return spawnSync(process.execPath, [cli, command, ...args], { cwd: p.dir, encoding: "utf8", env: base });
}
