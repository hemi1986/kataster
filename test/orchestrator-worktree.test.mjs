import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_ORCHESTRATOR_CONFIG } from "../.claude/orchestrator/config.ts";
import { dirtyPaths, git, lines, why } from "../.claude/orchestrator/git.ts";
import {
  createIntegration, createStoryWorktree, defaultBranch, markStarted, prepareWorktree, probeBacklog, probeStory, removeWorktree, runWorktrees,
  setupCommands,
} from "../.claude/orchestrator/worktree.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");
const NOW = new Date(2026, 11, 15, 10, 0, 0);
const DAY = "2026-12-15";

const config = (worktree = {}, limits = {}) => ({
  ...structuredClone(DEFAULT_ORCHESTRATOR_CONFIG),
  worktree: { ...DEFAULT_ORCHESTRATOR_CONFIG.worktree, ...worktree },
  limits: { ...DEFAULT_ORCHESTRATOR_CONFIG.limits, ...limits },
});

const write = (dir, path, content) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
};
const run = (dir, ...args) => {
  const r = git(dir, ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args]);
  assert.ok(r.ok, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

const story = (id, slug, { status = "ready", dependsOn = [], risk = "low", type = "chore", extra = "", criteria = "- [ ] The helper is extracted" } = {}) =>
  [
    "---",
    `id: ${id}`,
    `title: ${slug.replace(/-/g, " ")}`,
    `type: ${type}`,
    "priority: should",
    `status: ${status}`,
    `risk: ${risk}`,
    ...(dependsOn.length ? [`depends_on: [${dependsOn.join(", ")}]`] : []),
    extra,
    "---",
    "",
    ...(type === "chore" ? ["## Task", "Keep the order module tidy.", ""] : ["## Story", "Keep the order module tidy.", ""]),
    "## Acceptance Criteria",
    "",
    criteria,
    "",
  ].join("\n");

/**
 * An installed project `shop` with three `ready` stories, committed on `main`, and a bare `origin` it is pushed to.
 * The project's parent directory is the scratch directory, so the worktrees land next to it, inside the scratch.
 */
function project({ remote = true } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "kataster-wt-"));
  const dir = join(scratch, "shop");
  mkdirSync(dir);
  write(dir, "package.json", JSON.stringify({ name: "shop" }));
  write(dir, "src/order.ts", "export const order = 1;\n");
  write(dir, "docs/stories/ST-001-extract-helper.md", story("ST-001", "extract-helper"));
  write(dir, "docs/stories/ST-002-rename-module.md", story("ST-002", "rename-module", { dependsOn: ["ST-001"] }));
  write(dir, "docs/stories/ST-003-tidy-docs.md", story("ST-003", "tidy-docs", { risk: "high" }));
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  run(dir, "init", "-q", "-b", "main");
  // The orchestrator commits with the repository's own identity; a CI machine has none.
  run(dir, "config", "user.email", "t@example.test");
  run(dir, "config", "user.name", "T");
  run(dir, "add", "-A");
  run(dir, "commit", "-q", "-m", "base");
  let origin = null;
  if (remote) {
    origin = join(scratch, "origin.git");
    run(scratch, "init", "-q", "--bare", "-b", "main", origin);
    run(dir, "remote", "add", "origin", origin);
    run(dir, "push", "-q", "-u", "origin", "main");
  }
  return { scratch, dir, origin, profile: JSON.parse(readFileSync(join(dir, ".claude", "project.json"), "utf8")) };
}

/** Everything the main checkout is: branch, head, index, the files git sees and what they hold. */
function snapshot(dir) {
  return {
    branch: run(dir, "rev-parse", "--abbrev-ref", "HEAD"),
    head: run(dir, "rev-parse", "HEAD"),
    index: run(dir, "ls-files", "-s"),
    status: run(dir, "status", "--porcelain", "--untracked-files=all", "--ignored"),
    diff: run(dir, "diff", "HEAD"),
    stash: run(dir, "stash", "list"),
  };
}

/** Commits everything in the main checkout and pushes it, so the next run is cut from it. */
const publish = (p, message) => {
  run(p.dir, "add", "-A");
  run(p.dir, "commit", "-q", "-m", message);
  if (p.origin) run(p.dir, "push", "-q", "origin", "main");
};

const integration = (p, extra = {}) => {
  const r = createIntegration({ root: p.dir, config: config(), profile: p.profile, now: NOW, ...extra });
  assert.ok(r.ok, r.detail);
  return r;
};
const storyRun = (r) => ({ run: r.run, integrationBranch: r.branch, integrationWorktree: r.worktree });
const startStory = (p, r, id, branch) => {
  const w = createStoryWorktree({ root: p.dir, run: storyRun(r), story: { id, branch } });
  assert.ok(w.ok, w.detail);
  return w;
};

// --------------------------------------------------------------------------
// git.ts
// --------------------------------------------------------------------------
test("git: a result object, never an exception", () => {
  const p = project({ remote: false });
  const ok = git(p.dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  assert.deepEqual({ ok: ok.ok, stdout: ok.stdout, code: ok.code }, { ok: true, stdout: "main\n", code: 0 });

  const bad = git(p.dir, ["rev-parse", "--verify", "refs/heads/nope"]);
  assert.equal(bad.ok, false);
  assert.notEqual(bad.code, 0);
  assert.ok(why(bad));

  const nowhere = git(join(p.scratch, "does-not-exist"), ["status"]);
  assert.equal(nowhere.ok, false);
  assert.equal(nowhere.code, -1);
  assert.ok(nowhere.stderr);

  // No shell: a metacharacter is an argument, not a command.
  const echoed = git(p.dir, ["rev-parse", "--verify", "main; echo hacked"]);
  assert.equal(echoed.ok, false);
  assert.ok(!echoed.stdout.includes("hacked\n"));
  assert.deepEqual(lines(" a \n\n b\n"), ["a", "b"]);
});

test("dirtyPaths: the columns of the porcelain output stay intact", () => {
  const p = project({ remote: false });
  write(p.dir, "src/order.ts", "export const order = 2;\n");
  write(p.dir, "new file.txt", "x");
  run(p.dir, "mv", "docs/stories/ST-003-tidy-docs.md", "docs/stories/ST-003-tidy.md");
  const r = dirtyPaths(p.dir);
  assert.ok(r.ok);
  assert.deepEqual(r.paths.sort(), ["docs/stories/ST-003-tidy.md", "new file.txt", "src/order.ts"]);
  assert.equal(dirtyPaths(join(p.scratch, "nope")).ok, false);
});

// --------------------------------------------------------------------------
// The integration worktree
// --------------------------------------------------------------------------
test("createIntegration: cut from origin/main after a fetch, outside the repository, the main checkout untouched", () => {
  const p = project();
  // Someone else pushes after our last fetch: the run must start from that commit.
  const other = join(p.scratch, "other");
  run(p.scratch, "clone", "-q", p.origin, other);
  write(other, "src/other.ts", "export const other = 1;\n");
  run(other, "add", "-A");
  run(other, "commit", "-q", "-m", "elsewhere");
  run(other, "push", "-q", "origin", "main");
  const pushed = run(other, "rev-parse", "HEAD");
  assert.notEqual(run(p.dir, "rev-parse", "origin/main"), pushed);

  const before = snapshot(p.dir);
  const r = integration(p);
  assert.equal(r.run, DAY);
  assert.equal(r.branch, `staffellauf/${DAY}`);
  assert.equal(r.base, "origin/main");
  assert.equal(r.baseCommit, pushed);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.worktree, join(p.scratch, ".shop-worktrees", DAY, "integration"));
  assert.equal(run(r.worktree, "rev-parse", "HEAD"), pushed);
  assert.equal(run(r.worktree, "rev-parse", "--abbrev-ref", "HEAD"), `staffellauf/${DAY}`);
  assert.equal(git(p.dir, ["config", "branch.staffellauf/2026-12-15.merge"]).ok, false, "the branch does not track origin/main");
  assert.deepEqual(snapshot(p.dir), { ...before }, "branch, index, files and stash of the main checkout are as they were");
});

test("createIntegration: a second run on the same day is `-2`, a run without origin starts from the local branch", () => {
  const p = project({ remote: false });
  const first = integration(p);
  assert.equal(first.base, "main");
  assert.equal(first.baseCommit, run(p.dir, "rev-parse", "main"));
  const second = integration(p);
  assert.equal(second.run, `${DAY}-2`);
  assert.equal(second.branch, `staffellauf/${DAY}-2`);
  assert.equal(second.worktree, join(p.scratch, ".shop-worktrees", `${DAY}-2`, "integration"));
  assert.equal(integration(p).run, `${DAY}-3`);
});

test("createIntegration: a run name taken on the old prefix is taken – the new run is `<day>-2` on `staffellauf/<day>-2`", () => {
  const p = project();
  run(p.dir, "branch", `marathon/${DAY}`, "main");
  const r = integration(p);
  assert.equal(r.run, `${DAY}-2`);
  assert.equal(r.branch, `staffellauf/${DAY}-2`);
  assert.equal(r.worktree, join(p.scratch, ".shop-worktrees", `${DAY}-2`, "integration"));
});

test("createIntegration: the old prefix counts on origin and by its worktree directory as well", () => {
  const p = project();
  // only on origin: pushed from a branch that is deleted locally again
  run(p.dir, "branch", `marathon/${DAY}`, "main");
  run(p.dir, "push", "-q", "origin", `marathon/${DAY}`);
  run(p.dir, "branch", "-q", "-D", `marathon/${DAY}`);
  assert.equal(integration(p).run, `${DAY}-2`);
  // only a worktree directory of a run whose branch is gone
  mkdirSync(join(p.scratch, ".shop-worktrees", `${DAY}-3`), { recursive: true });
  const r = integration(p);
  assert.equal(r.run, `${DAY}-4`);
  assert.equal(r.branch, `staffellauf/${DAY}-4`);
});

test("createIntegration: an unreachable origin falls back to the last fetched state, with a warning", () => {
  const p = project();
  run(p.dir, "remote", "set-url", "origin", join(p.scratch, "gone.git"));
  const r = integration(p);
  assert.equal(r.base, "origin/main");
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /git fetch origin main failed/);
});

test("createIntegration: no default branch is a failure, and `repo.defaultBranch` is honoured", () => {
  const p = project({ remote: false });
  const missing = createIntegration({ root: p.dir, config: config(), profile: { repo: { defaultBranch: "trunk" } }, now: NOW });
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /'trunk' does not exist/);
  run(p.dir, "branch", "trunk");
  const r = createIntegration({ root: p.dir, config: config(), profile: { repo: { defaultBranch: "trunk" } }, now: NOW });
  assert.ok(r.ok);
  assert.equal(r.base, "trunk");
  assert.equal(defaultBranch({}), "main");
  assert.equal(defaultBranch({ repo: { defaultBranch: " dev " } }), "dev");
  assert.equal(defaultBranch({ repo: { defaultBranch: 3 } }), "main");
});

test("createIntegration: `baseBranch` cuts the run from origin/<base> after a fetch, not from the default branch", () => {
  const p = project();
  // The feature branch is on origin only: the fetch of the run brings it.
  const other = join(p.scratch, "other");
  run(p.scratch, "clone", "-q", p.origin, other);
  run(other, "switch", "-q", "-c", "feature/big-thing");
  write(other, "src/big.ts", "export const big = 1;\n");
  run(other, "add", "-A");
  run(other, "commit", "-q", "-m", "feature");
  run(other, "push", "-q", "origin", "feature/big-thing");
  const pushed = run(other, "rev-parse", "HEAD");

  const r = integration(p, { baseBranch: "feature/big-thing" });
  assert.equal(r.base, "origin/feature/big-thing");
  assert.equal(r.baseBranch, "feature/big-thing");
  assert.equal(r.baseCommit, pushed);
  assert.equal(run(r.worktree, "rev-parse", "HEAD"), pushed);
  assert.equal(integration(p).baseBranch, "main", "without it: the default branch");
});

test("createIntegration: a `baseBranch` that exists nowhere is a failure that names it", () => {
  const p = project({ remote: false });
  const missing = createIntegration({ root: p.dir, config: config(), profile: p.profile, now: NOW, baseBranch: "feature/nope" });
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /the base branch 'feature\/nope' does not exist/);
  run(p.dir, "branch", "feature/local");
  const r = integration(p, { baseBranch: "feature/local" });
  assert.equal(r.base, "feature/local");
  assert.equal(r.baseBranch, "feature/local");
});

test("createIntegration: a `baseBranch` that is only local while origin exists starts from it and says to push it", () => {
  const p = project();
  run(p.dir, "branch", "feature/local");
  const r = integration(p, { baseBranch: "feature/local" });
  assert.equal(r.base, "feature/local");
  // The failed fetch is a warning of its own.
  assert.match(r.warnings.join("\n"), /origin\/feature\/local does not exist – the run starts from the local branch 'feature\/local'; push 'feature\/local' before the run ends/);
});

test("runWorktrees: next to the repository, or below `worktree.root`", () => {
  assert.equal(runWorktrees("/work/shop", "2026-12-15", config()), "/work/shop/../.shop-worktrees/2026-12-15".replace("/shop/..", ""));
  assert.equal(runWorktrees("/work/shop", "r", config({ root: "/fast/wt" })), "/fast/wt/r");
  assert.equal(runWorktrees("/work/shop", "r", config({ root: "../wt" })), "/work/wt/r");
});

// --------------------------------------------------------------------------
// A story's worktree
// --------------------------------------------------------------------------
test("createStoryWorktree: a new branch from the integration branch, next to the integration worktree", () => {
  const p = project();
  const r = integration(p);
  const before = snapshot(p.dir);
  const w = startStory(p, r, "ST-001", "st-001-extract-helper");
  assert.equal(w.worktree, join(dirname(r.worktree), "st-001"));
  assert.equal(w.renamedTo, null);
  assert.equal(run(w.worktree, "rev-parse", "--abbrev-ref", "HEAD"), "st-001-extract-helper");
  assert.equal(run(w.worktree, "rev-parse", "HEAD"), r.baseCommit);
  assert.equal(git(p.dir, ["config", "branch.st-001-extract-helper.merge"]).ok, false);
  assert.deepEqual(snapshot(p.dir), before);
  // A second call finds the directory: nothing is overwritten.
  const again = createStoryWorktree({ root: p.dir, run: storyRun(r), story: { id: "ST-001", branch: "st-001-extract-helper" } });
  assert.equal(again.ok, false);
  assert.match(again.detail, /exists already/);
});

test("createStoryWorktree: a branch without commits of its own is reused and brought up to the integration branch", () => {
  const p = project();
  run(p.dir, "branch", "st-001-extract-helper");
  // The base moves on: the old branch is behind it.
  write(p.dir, "src/more.ts", "export const more = 1;\n");
  publish(p, "more");
  const r = integration(p);
  const w = startStory(p, r, "ST-001", "st-001-extract-helper");
  assert.equal(w.renamedTo, null);
  assert.equal(run(w.worktree, "rev-parse", "HEAD"), r.baseCommit);
  assert.equal(run(p.dir, "branch", "--list", "st-001-extract-helper").replace(/^[*+ ]+/, ""), "st-001-extract-helper");
});

test("createStoryWorktree: a branch with commits of its own is renamed, never deleted, and the story starts anew", () => {
  const p = project();
  run(p.dir, "checkout", "-q", "-b", "st-001-extract-helper");
  write(p.dir, "src/order.ts", "export const order = 'mine';\n");
  run(p.dir, "commit", "-q", "-am", "ST-001: my work");
  const mine = run(p.dir, "rev-parse", "HEAD");
  run(p.dir, "checkout", "-q", "main");
  const r = integration(p);
  const before = snapshot(p.dir);

  const w = startStory(p, r, "ST-001", "st-001-extract-helper");
  assert.equal(w.renamedTo, `kataster/${DAY}/st-001-extract-helper`);
  assert.equal(run(p.dir, "rev-parse", `kataster/${DAY}/st-001-extract-helper`), mine, "the work is kept under the new name");
  assert.equal(run(w.worktree, "rev-parse", "HEAD"), r.baseCommit, "the story starts from the integration branch");
  assert.equal(run(w.worktree, "rev-parse", "--abbrev-ref", "HEAD"), "st-001-extract-helper");
  assert.deepEqual(snapshot(p.dir), before);
});

test("createStoryWorktree: a branch the main checkout has checked out is left alone", () => {
  const p = project();
  run(p.dir, "checkout", "-q", "-b", "st-001-extract-helper");
  write(p.dir, "src/order.ts", "export const order = 'mine';\n");
  run(p.dir, "commit", "-q", "-am", "ST-001: my work");
  const r = integration(p);
  const before = snapshot(p.dir);
  const w = createStoryWorktree({ root: p.dir, run: storyRun(r), story: { id: "ST-001", branch: "st-001-extract-helper" } });
  assert.equal(w.ok, false);
  assert.match(w.detail, /checked out in/);
  assert.deepEqual(snapshot(p.dir), before, "not switched, not renamed");
  assert.equal(existsSync(join(dirname(r.worktree), "st-001")), false);
});

test("createStoryWorktree: a renamed target that exists is an error, nothing is touched", () => {
  const p = project();
  run(p.dir, "checkout", "-q", "-b", "st-001-extract-helper");
  write(p.dir, "src/order.ts", "export const order = 'mine';\n");
  run(p.dir, "commit", "-q", "-am", "ST-001: my work");
  run(p.dir, "checkout", "-q", "main");
  const r = integration(p);
  run(p.dir, "branch", `kataster/${DAY}/st-001-extract-helper`, "main");
  const w = createStoryWorktree({ root: p.dir, run: storyRun(r), story: { id: "ST-001", branch: "st-001-extract-helper" } });
  assert.equal(w.ok, false);
  assert.match(w.detail, /exists already/);
  assert.ok(git(p.dir, ["rev-parse", "--verify", "--quiet", "refs/heads/st-001-extract-helper"]).ok);
});

// --------------------------------------------------------------------------
// prepareWorktree
// --------------------------------------------------------------------------
const prepare = (p, worktree, cfg, profile = p.profile) => prepareWorktree({ root: p.dir, worktree, config: cfg, profile });

test("prepareWorktree: yaml is a copy, not a link, and the tree stays clean", () => {
  const p = project();
  const w = startStory(p, integration(p), "ST-001", "st-001-extract-helper");
  const r = prepare(p, w.worktree, config({ setup: [] }));
  assert.ok(r.ok, r.detail);
  const target = join(w.worktree, ".claude", "node_modules", "yaml");
  assert.ok(existsSync(join(target, "package.json")));
  assert.equal(lstatSync(target).isSymbolicLink(), false);
  assert.equal(lstatSync(join(target, "package.json")).isSymbolicLink(), false);
  assert.equal(run(w.worktree, "status", "--porcelain"), "");
});

test("prepareWorktree: `worktree.copy` brings ignored files along, a missing or outside path is an error", () => {
  const p = project();
  write(p.dir, ".gitignore", `${readFileSync(join(p.dir, ".gitignore"), "utf8")}\n.env.test\n`);
  publish(p, "ignore env");
  write(p.dir, ".env.test", "DB=test\n");
  const w = startStory(p, integration(p), "ST-001", "st-001-extract-helper");
  assert.ok(prepare(p, w.worktree, config({ setup: [], copy: [".env.test"] })).ok);
  assert.equal(readFileSync(join(w.worktree, ".env.test"), "utf8"), "DB=test\n");

  const missing = prepare(p, w.worktree, config({ setup: [], copy: [".env.missing"] }));
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /'\.env\.missing' does not exist/);
  for (const bad of ["../secret", "/etc/passwd"]) {
    const r = prepare(p, w.worktree, config({ setup: [], copy: [bad] }));
    assert.equal(r.ok, false);
    assert.match(r.detail, /not a path inside the repository/);
  }
});

test("prepareWorktree: a setup that changes a tracked file fails and names it", () => {
  const p = project();
  const w = startStory(p, integration(p), "ST-001", "st-001-extract-helper");
  const r = prepare(p, w.worktree, config({ setup: ["node -e \"require('fs').writeFileSync('package.json', '{\\\"name\\\":\\\"changed\\\"}')\""] }));
  assert.equal(r.ok, false);
  assert.match(r.detail, /not clean after setup: package\.json/);
});

test("prepareWorktree: a failing setup command fails with its output; commands run in order inside the worktree", () => {
  const p = project();
  const w = startStory(p, integration(p), "ST-001", "st-001-extract-helper");
  const bad = prepare(p, w.worktree, config({ setup: ["node -e \"console.error('boom'); process.exit(3)\"", "node -e \"process.exit(0)\""] }));
  assert.equal(bad.ok, false);
  assert.match(bad.detail, /failed \(exit 3\): .*boom/s);

  const w2 = startStory(p, integration(p), "ST-002", "st-002-rename-module");
  const ok = prepare(p, w2.worktree, config({ setup: ["node -e \"require('fs').writeFileSync('.git-ignored-probe', require('path').basename(process.cwd()))\""] }));
  assert.equal(ok.ok, false, "an untracked file left by the setup is not a clean tree");
  assert.match(ok.detail, /\.git-ignored-probe/);
  assert.equal(readFileSync(join(w2.worktree, ".git-ignored-probe"), "utf8"), "st-002", "the command ran in the worktree");
});

test("setupCommands: `worktree.setup`, else `commands.install` when there is a package.json", () => {
  const p = project();
  assert.deepEqual(setupCommands(config({ setup: ["a", "b"] }), p.profile, p.dir), ["a", "b"]);
  assert.deepEqual(setupCommands(config({ setup: [] }), p.profile, p.dir), []);
  assert.deepEqual(setupCommands(config(), { commands: { install: " pnpm install " } }, p.dir), ["pnpm install"]);
  assert.deepEqual(setupCommands(config(), { commands: { install: "" } }, p.dir), []);
  assert.deepEqual(setupCommands(config(), {}, p.dir), []);
  assert.deepEqual(setupCommands(config(), { commands: { install: "go mod download" } }, join(p.scratch, "empty")), []);
});

// --------------------------------------------------------------------------
// The story status commit
// --------------------------------------------------------------------------
test("markStarted: `in-progress` is committed on the story branch, the integration branch still says `ready`", () => {
  const p = project();
  const r = integration(p);
  const w = startStory(p, r, "ST-001", "st-001-extract-helper");
  assert.ok(prepare(p, w.worktree, config({ setup: [] })).ok);
  const before = snapshot(p.dir);
  const started = markStarted(w.worktree, "ST-001");
  assert.ok(started.ok, started.detail);

  assert.equal(run(w.worktree, "log", "-1", "--format=%s"), "ST-001: start");
  assert.equal(run(w.worktree, "show", "--name-only", "--format=", "HEAD"), "docs/stories/ST-001-extract-helper.md");
  assert.match(readFileSync(join(w.worktree, "docs/stories/ST-001-extract-helper.md"), "utf8"), /^status: in-progress$/m);
  assert.equal(run(w.worktree, "status", "--porcelain"), "");
  assert.match(run(r.worktree, "show", "HEAD:docs/stories/ST-001-extract-helper.md"), /^status: ready$/m);
  assert.deepEqual(snapshot(p.dir), before);
});

test("markStarted: a story that cannot start is a failure, with the script's own reason", () => {
  const p = project();
  const w = startStory(p, integration(p), "ST-002", "st-002-rename-module");
  assert.ok(prepare(p, w.worktree, config({ setup: [] })).ok);
  const r = markStarted(w.worktree, "ST-002");
  assert.equal(r.ok, false);
  assert.match(r.detail, /ST-001/, "ST-002 waits for ST-001, which is not done");
  assert.equal(run(w.worktree, "status", "--porcelain"), "");
});

// --------------------------------------------------------------------------
// The probe
// --------------------------------------------------------------------------
test("probeBacklog: the ready stories in backlog order, with lane, open dependencies and branch", () => {
  const p = project();
  const r = integration(p);
  const w = startStory(p, r, "ST-001", "st-001-extract-helper");
  assert.ok(prepare(p, w.worktree, config({ setup: [] })).ok);
  const got = probeBacklog(w.worktree);
  assert.ok(got.ok, got.detail);
  assert.deepEqual(got.entries.map((e) => e.id), ["ST-001", "ST-002", "ST-003"], "backlog order: priority, then ID, a story after its dependency");
  assert.deepEqual(got.entries.find((e) => e.id === "ST-001"), {
    id: "ST-001", title: "extract helper", type: "chore", status: "ready", lane: "fast", aggregate: null, feature: null, touches: [], openDeps: [], branch: "st-001-extract-helper", human: [],
  });
  assert.equal(got.entries.find((e) => e.id === "ST-003").lane, "light", "risk high on a chore is not the fast lane");
  assert.deepEqual(got.entries.find((e) => e.id === "ST-002").openDeps, ["ST-001"]);

  const started = markStarted(w.worktree, "ST-001");
  assert.ok(started.ok, started.detail);
  const after = probeBacklog(w.worktree);
  assert.deepEqual(after.entries.map((e) => e.id), ["ST-002", "ST-003"], "in-progress is not handed out again");
});

test("probeBacklog: the branch follows `repo.storyBranch`", () => {
  const p = project();
  const profile = { ...p.profile, repo: { ...(p.profile.repo ?? {}), storyBranch: "feature/{story}" } };
  write(p.dir, ".claude/project.json", JSON.stringify(profile, null, 2));
  publish(p, "story branch");
  const r = integration(p);
  assert.ok(prepare(p, r.worktree, config({ setup: [] })).ok);
  const got = probeBacklog(r.worktree);
  assert.ok(got.ok, got.detail);
  assert.equal(got.entries[0].branch, "feature/st-001-extract-helper");
});

test("probeStory: status, lane, checklist, coverage, what is left to build and the test files", () => {
  const p = project();
  write(
    p.dir,
    "docs/stories/ST-004-place-order.md",
    story("ST-004", "place-order", {
      type: "domain", risk: "medium",
      extra: "aggregate: AGG-Order\ncommand: CMD-PlaceOrder",
      criteria: "```gherkin\nScenario: Order is placed\n  Given a cart\n  When the customer orders\n  Then an order exists\n\nScenario: Empty cart is refused\n  Given an empty cart\n  When the customer orders\n  Then it is refused\n```",
    }),
  );
  write(p.dir, "src/order.test.ts", "test('ST-004: Order is placed', () => {});\n");
  write(p.dir, "src/helper.ts", "export const h = 1;\n");
  publish(p, "story");
  const r = integration(p);
  assert.ok(prepare(p, r.worktree, config({ setup: [] })).ok);

  const domain = probeStory(r.worktree, "st-004");
  assert.ok(domain.ok, domain.detail);
  assert.equal(domain.story.status, "ready");
  assert.equal(domain.story.lane, "full");
  assert.deepEqual(domain.story.coverage, { covered: ["Order is placed"], missing: ["Empty cart is refused"] });
  assert.match(domain.story.buildErrors.join("\n"), /Empty cart is refused/);
  assert.deepEqual(domain.story.testFiles, ["src/order.test.ts"]);

  const chore = probeStory(r.worktree, "ST-001");
  assert.deepEqual(chore.story.checklist, [{ done: false, text: "The helper is extracted" }]);
  assert.equal(chore.story.lane, "fast");
  assert.match(chore.story.buildErrors.join("\n"), /1 unticked/);

  const none = probeStory(r.worktree, "ST-099");
  assert.equal(none.ok, false);
  assert.match(none.detail, /ST-099/);
});

test("probe.ts: JSON and nothing else – a wrong call is exit 2, a failure is JSON on stdout and exit 1", () => {
  const p = project();
  const r = integration(p);
  assert.ok(prepare(p, r.worktree, config({ setup: [] })).ok);
  const probe = (...args) => spawnSync(process.execPath, [join(r.worktree, ".claude", "orchestrator", "probe.ts"), ...args], { cwd: r.worktree, encoding: "utf8" });
  const backlog = probe("backlog");
  assert.equal(backlog.status, 0, backlog.stderr);
  assert.ok(Array.isArray(JSON.parse(backlog.stdout)));
  assert.equal(backlog.stderr, "");
  for (const args of [[], ["nope"], ["story"], ["backlog", "ST-001"], ["story", "ST-001", "ST-002"]]) assert.equal(probe(...args).status, 2, args.join(" "));
  const missing = probe("story", "ST-099");
  assert.equal(missing.status, 1);
  assert.match(JSON.parse(missing.stdout).error, /ST-099/);
});

test("the probe reads the worktree it runs in, not the main checkout", () => {
  const p = project();
  const r = integration(p);
  assert.ok(prepare(p, r.worktree, config({ setup: [] })).ok);
  // A story that exists on the integration branch only.
  write(r.worktree, "docs/stories/ST-009-only-here.md", story("ST-009", "only-here"));
  run(r.worktree, "add", "-A");
  run(r.worktree, "commit", "-q", "-m", "only here");
  assert.ok(probeBacklog(r.worktree).entries.some((e) => e.id === "ST-009"));
  assert.ok(!existsSync(join(p.dir, "docs/stories/ST-009-only-here.md")));
});

test("verify.ts runs in a new worktree", () => {
  const p = project();
  const w = startStory(p, integration(p), "ST-001", "st-001-extract-helper");
  assert.ok(prepare(p, w.worktree, config({ setup: [] })).ok);
  const r = spawnSync(process.execPath, [join(w.worktree, ".claude", "skills", "implement", "scripts", "verify.ts")], { cwd: w.worktree, encoding: "utf8" });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(existsSync(join(w.worktree, ".claude", "state", "last-verify.json")), "the result lands in the worktree, not in the main checkout");
  assert.ok(!existsSync(join(p.dir, ".claude", "state", "last-verify.json")));
});

// --------------------------------------------------------------------------
// Removing
// --------------------------------------------------------------------------
test("removeWorktree: a clean worktree goes, one with an untracked file stays and says why", () => {
  const p = project();
  const r = integration(p);
  const a = startStory(p, r, "ST-001", "st-001-extract-helper");
  const b = startStory(p, r, "ST-003", "st-003-tidy-docs");
  write(b.worktree, "scratch.txt", "mine");

  const gone = removeWorktree(p.dir, a.worktree);
  assert.ok(gone.ok, gone.detail);
  assert.equal(existsSync(a.worktree), false);

  const kept = removeWorktree(p.dir, b.worktree);
  assert.equal(kept.ok, false);
  assert.match(kept.detail, /untracked files|contains modified or untracked/);
  assert.ok(existsSync(join(b.worktree, "scratch.txt")));
  assert.ok(git(p.dir, ["rev-parse", "--verify", "--quiet", "refs/heads/st-001-extract-helper"]).ok, "branches are never deleted");
});

// --------------------------------------------------------------------------
// The whole of it – and the main checkout
// --------------------------------------------------------------------------
test("a story from nothing to started: the main checkout is unchanged at every step", () => {
  const p = project();
  const before = snapshot(p.dir);
  const r = integration(p);
  assert.deepEqual(snapshot(p.dir), before);
  assert.ok(prepare(p, r.worktree, config({ setup: [] })).ok);
  const backlog = probeBacklog(r.worktree);
  assert.ok(backlog.ok);
  const first = backlog.entries.find((e) => e.openDeps.length === 0);
  const w = startStory(p, r, first.id, first.branch);
  assert.ok(prepare(p, w.worktree, config({ setup: [] })).ok);
  assert.ok(markStarted(w.worktree, first.id).ok);
  assert.deepEqual(snapshot(p.dir), before);
  assert.deepEqual(
    lines(run(w.worktree, "log", "--format=%s", `${r.branch}..HEAD`)),
    ["ST-001: start"],
  );
});
