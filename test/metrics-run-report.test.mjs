import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// --------------------------------------------------------------------------
// The report of an orchestrator run (T14): steps per story, cost per kind of step
// --------------------------------------------------------------------------
const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "bin", "kataster.mjs");
const yamlSource = resolve(here, "..", ".claude", "node_modules", "yaml");

function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-run-report-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  const profile = JSON.parse(readFileSync(join(dir, ".claude", "project.json"), "utf8"));
  profile.metrics = { prices: { m1: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 } } };
  write(dir, ".claude/project.json", JSON.stringify(profile, null, 2));
  return dir;
}

const report = (dir, args) => {
  const r = spawnSync(process.execPath, [join(dir, ".claude", "skills", "metrics", "scripts", "story-metrics.ts"), "report", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, KATASTER_METRICS_STATE: join(dir, "state") } });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return r.stdout;
};

const RUN = "2026-12-15";
const step = (n, name, round, ms, extra = {}) => ({ run: RUN, step: name, n, round, harness: "claude", session: `s${n}`, model: "m1", startedAt: "2026-12-15T10:00:00.000Z", ms, usage: null, result: "ok", ...extra });
const entry = (target, n, phase, model, tokens, ms, extra = {}) => ({
  key: `${RUN}|${n}`, target, phase, harness: "claude-code", run: RUN, session: `s${n}`, agent: "story-builder", agentType: "story-builder",
  model, provider: model ? "anthropic" : null, start: "2026-12-15T10:00:00.000Z", end: "2026-12-15T10:10:00.000Z", messages: 1,
  tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, ...tokens },
  harnessCostUsd: null, agentMs: ms, userWaitMs: 0, recorded: "2026-12-15T11:00:00.000Z", ...extra,
});
const file = (target, body) => `${JSON.stringify({ version: 1, target, entries: [], ...body })}\n`;

function fixture() {
  const dir = repo();
  for (const id of ["ST-001", "ST-002", "ST-003"]) {
    write(dir, `docs/stories/${id}-x.md`, `---\nid: ${id}\ntitle: Story ${id}\ntype: chore\npriority: should\nstatus: done\n---\n\n## Acceptance Criteria\n- [x] one\n`);
  }
  // ST-001: a fix round and a wait for a limit. m1 costs $1 per million input tokens and $2 per million output tokens.
  write(dir, "docs/stories/metrics/ST-001.json", file("ST-001", {
    entries: [
      entry("ST-001", 1, "implementierung", "m1", { input: 1_000_000 }, 600_000),
      entry("ST-001", 3, "review-code-reviewer", "m1", { output: 1_000_000 }, 120_000),
      entry("ST-001", 4, "fixes", "m1", { input: 1_000_000 }, 200_000),
    ],
    steps: [step(1, "implement", 0, 600_000), step(2, "gates", 0, 60_000, { harness: null, session: null, model: null }), step(3, "code-reviewer", 0, 120_000), step(4, "implement", 1, 300_000, { waitedMs: 100_000 }), step(5, "merge", 1, 40_000, { harness: null, session: null, model: null })],
  }));
  // ST-002: no model named (the harness's default); only the harness's own cost figure knows what it cost.
  write(dir, "docs/stories/metrics/ST-002.json", file("ST-002", {
    entries: [entry("ST-002", 1, "implementierung", null, { input: 1000 }, 100_000, { harnessCostUsd: 0.75 })],
    steps: [step(1, "implement", 0, 100_000, { model: null }), step(2, "merge", 0, 20_000, { harness: null, session: null, model: null })],
  }));
  // ST-003: written before the orchestrator kept steps.
  write(dir, "docs/stories/metrics/ST-003.json", file("ST-003", { entries: [{ ...entry("ST-003", 1, "implementierung", "m1", { input: 1_000_000 }, 60_000), key: "old|1" }] }));
  return dir;
}

test("report: cost, tokens and time per kind of step with their share, the stories without a fix round, the wait on its own line", () => {
  const dir = fixture();
  const data = JSON.parse(report(dir, ["--json"]));
  assert.equal(data.runs.stories, 2, "ST-003 has no steps");
  assert.equal(data.runs.withoutFixRound, 1);
  assert.equal(data.runs.waitMs, 100_000);
  const kind = (name) => data.runs.kinds.find((k) => k.kind === name);
  assert.deepEqual(data.runs.kinds.map((k) => [k.kind, k.steps]), [["build", 2], ["fix", 1], ["code-reviewer", 1], ["gates", 1], ["merge", 2]]);
  assert.equal(kind("build").sum.costUsd, 1.75, "$1 for the first; the second has no model, so the harness's own $0.75 counts");
  assert.equal(kind("fix").sum.costUsd, 1);
  assert.equal(kind("code-reviewer").sum.costUsd, 2);
  assert.equal(kind("gates").sum.costUsd, 0);
  assert.equal(kind("fix").sum.agentMs, 200_000, "the time is without the wait");
  assert.equal(kind("build").sum.tokens.input, 1_001_000);
  assert.equal(kind("merge").sum.agentMs, 60_000);

  const text = report(dir, []);
  assert.match(text, /## Steps of `kataster staffellauf`/);
  assert.match(text, /2 stories, 1 of them without a fix round \(50%\)/);
  assert.match(text, /\| build\s+\|\s+2 \|\s+\$1\.75 \|\s+37% \|/);
  assert.match(text, /\| code-reviewer\s+\|\s+1 \|\s+\$2\.00 \|\s+42% \|/);
  assert.match(text, /\| total\s+\|\s+7 \|\s+\$4\.75 \|\s+100% \|/);
  assert.match(text, /Waiting for a rate limit, a usage limit or a provider: 1m 40s/);
});

test("report: a story's own report has the table of its steps; a story file from before has none and still counts", () => {
  const dir = fixture();
  const one = report(dir, ["--story", "ST-001"]);
  assert.match(one, /## Steps\n/);
  assert.match(one, /\| 4 \| implement\s+\|\s+1 \| m1\s+\|[^\n]*\|\s+3m 20s \|\s+1m 40s \|/, "the fix round, with its wait");
  assert.match(one, /\| 2 \| gates\s+\|\s+0 \| –\s+\|\s+–\s+\|\s+–\s+\|\s+– \|/);
  const old = report(dir, ["--story", "ST-003"]);
  assert.doesNotMatch(old, /## Steps/);
  assert.match(old, /implementierung/);
});

test("report: without an orchestrator run there is no section for it", () => {
  const dir = repo();
  write(dir, "docs/stories/ST-003-x.md", "---\nid: ST-003\ntitle: Old\ntype: chore\npriority: should\nstatus: done\n---\n\n## Acceptance Criteria\n- [x] one\n");
  write(dir, "docs/stories/metrics/ST-003.json", file("ST-003", { entries: [{ ...entry("ST-003", 1, "implementierung", "m1", { input: 1000 }, 1000), key: "old|1" }] }));
  assert.equal(JSON.parse(report(dir, ["--json"])).runs, null);
  assert.doesNotMatch(report(dir, []), /kataster staffellauf/);
});

test("report: an entry without a model whose harness cost is 0 for tokens that were used has no price, never $0", () => {
  const dir = repo();
  write(dir, "docs/stories/ST-004-x.md", "---\nid: ST-004\ntitle: Subscription\ntype: chore\npriority: should\nstatus: done\n---\n\n## Acceptance Criteria\n- [x] one\n");
  write(dir, "docs/stories/metrics/ST-004.json", file("ST-004", {
    entries: [entry("ST-004", 1, "implementierung", null, { input: 5000 }, 60_000, { harnessCostUsd: 0 })],
    steps: [step(1, "implement", 0, 60_000, { model: null })],
  }));
  const data = JSON.parse(report(dir, ["--json"]));
  const build = data.runs.kinds.find((k) => k.kind === "build");
  assert.equal(build.sum.costUsd, null, "no price: not 0");
  assert.match(report(dir, []), /no price|unpriced|without a price/i);
});
