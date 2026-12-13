import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isReusablePath, reuseRefusal } from "../.claude/lib/engineering.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");

const green = (over = {}) => ({
  at: "2026-12-13T10:00:00.000Z",
  branch: "st-012-place-order",
  commit: "abc1234",
  dirty: false,
  ok: true,
  steps: [{ name: "test", ok: true }],
  ...over,
});

test("reuse: metrics and review files are the only paths that may change", () => {
  assert.equal(isReusablePath("docs/stories/metrics/ST-012.json"), true);
  assert.equal(isReusablePath("docs/reviews/ST-012-code-review.md"), true);
  for (const p of ["src/order.ts", "docs/stories/ST-012-place-order.md", "docs/domain/events.yaml", "package-lock.json"]) {
    assert.equal(isReusablePath(p), false, p);
  }
});

test("reuse: a green run on committed code stands when nothing but bookkeeping changed", () => {
  assert.equal(reuseRefusal(green(), [], [], false), null);
  assert.equal(reuseRefusal(green(), ["docs/reviews/ST-012-acceptance.md", "docs/stories/metrics/ST-012.json"], ["docs/stories/metrics/ST-012.json"], false), null);
});

test("reuse: refused for no run, a red run, uncommitted code, changed code or missing browser tests", () => {
  assert.equal(reuseRefusal(null, [], [], false), "no earlier run");
  assert.equal(reuseRefusal(green({ ok: false }), [], [], false), "the last run was red");
  assert.equal(reuseRefusal(green({ dirty: true }), [], [], false), "the last run was on uncommitted code");
  assert.match(reuseRefusal(green(), ["src/order.ts"], [], false), /changed since abc1234: src\/order\.ts/);
  assert.match(reuseRefusal(green(), [], ["src/order.ts"], false), /changed since abc1234: src\/order\.ts/);
  assert.match(reuseRefusal(green(), ["docs/stories/ST-012-place-order.md"], [], false), /changed since/);
  assert.match(reuseRefusal(green(), null, [], false), /git cannot compare/);
  assert.equal(reuseRefusal(green(), [], [], true), "the last run had no browser tests");
  assert.equal(reuseRefusal(green({ steps: [{ name: "e2e", ok: true }] }), [], [], true), null);
  assert.equal(reuseRefusal(green({ steps: [{ name: "e2e", ok: true, skipped: true }] }), [], [], true), "the last run had no browser tests");
});

function git(dir, ...args) {
  const r = spawnSync("git", ["-c", "user.email=verify@example.test", "-c", "user.name=Verify", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}

function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
}

/** An installed project with a story branch verified green and merged with --no-ff into `marathon/run-1`. */
function merged() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-verify-reuse-"));
  write(dir, "package.json", JSON.stringify({ name: "shop" }));
  write(dir, "src/order.ts", "export const order = 1;\n");
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  git(dir, "init", "-q", "-b", "marathon/run-1");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "switch", "-q", "-c", "st-012-place-order");
  write(dir, "src/order.ts", "export const order = 2;\n");
  git(dir, "commit", "-q", "-am", "ST-012: work");
  const verified = git(dir, "rev-parse", "--short", "HEAD");
  write(dir, ".claude/state/last-verify.json", JSON.stringify(green({ commit: verified })));
  write(dir, "docs/reviews/ST-012-code-review.md", "# Review\n");
  git(dir, "add", "docs/reviews");
  git(dir, "commit", "-q", "-m", "ST-012: review round 1");
  git(dir, "switch", "-q", "marathon/run-1");
  git(dir, "merge", "-q", "--no-ff", "st-012-place-order", "-m", "Merge ST-012");
  return { dir, verified };
}

const verify = (dir, ...args) =>
  spawnSync(process.execPath, [join(dir, ".claude", "skills", "implement", "scripts", "verify.ts"), ...args], { cwd: dir, encoding: "utf8" });
const state = (dir) => JSON.parse(readFileSync(join(dir, ".claude", "state", "last-verify.json"), "utf8"));

test("verify --reuse records the story branch's green run for a merge that changed no code", () => {
  const { dir, verified } = merged();
  const r = verify(dir, "--reuse");
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, new RegExp(`verify reused: the code is the code of the green run on st-012-place-order@${verified}`));
  assert.doesNotMatch(r.stdout, /━━ events\.yaml ━━/);
  const s = state(dir);
  assert.equal(s.branch, "marathon/run-1");
  assert.equal(s.commit, git(dir, "rev-parse", "--short", "HEAD"));
  assert.equal(s.ok, true);
  assert.deepEqual(s.reusedFrom, { branch: "st-012-place-order", commit: verified, at: "2026-12-13T10:00:00.000Z" });
});

test("verify --reuse runs every step when the merge brought code the green run did not see", () => {
  const { dir } = merged();
  write(dir, "src/order.ts", "export const order = 3;\n");
  git(dir, "commit", "-q", "-am", "other work");
  const r = verify(dir, "--reuse");
  assert.match(r.stdout, /not reused \(changed since [0-9a-f]+: src\/order\.ts\) – running every step/);
  assert.match(r.stdout, /━━ events\.yaml ━━/);
  assert.equal(state(dir).reusedFrom, undefined);
});
