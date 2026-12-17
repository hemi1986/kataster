import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appendEntries, appendReview, appendSteps, readMetricsFile } from "../.claude/lib/metrics.ts";
import { entryOf, phaseOf, writeStoryMetrics } from "../.claude/orchestrator/metrics.ts";
import { commit, finding, implemented, ok, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, builds, launch, project, RUN, sh, write } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// The metrics of a story (T14): from `story.steps`, written with the books of the merge
// --------------------------------------------------------------------------
const METRICS = "docs/stories/metrics/ST-001.json";
const read = (dir, path = METRICS) => JSON.parse(readFileSync(join(dir, path), "utf8"));
const withUsage = (script, usage) => (request, n) => ({ ...script(request, n), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null, ...usage } });

/** A light-lane story with one fix round: builder, review with a blocker, fix, second review. */
async function withFixRound(p) {
  const blocker = finding({ severity: "blocker", mergeBlocker: "security", file: "src/helper.ts", line: 1 });
  return launch(p, [
    withUsage(builds(), { input: 1000, output: 200, cacheRead: 5000, cacheWrite: 300, costUsd: 0.5 }),
    withUsage(() => ok(reviewed({ verdict: "pass", findings: [blocker] }), { session: "ses_r1" }), { input: 400, output: 100, costUsd: 0.2 }),
    withUsage((request) => {
      commit(request.cwd, "src/helper.ts", "export const helper = (x: number) => (Number.isFinite(x) ? x : 0);\n", "ST-001: validate the input");
      return ok(implemented({
        resolved: [{ id: "CR-1", action: "fixed", note: "rejects what is not a number" }],
        criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }],
      }), { session: "ses_b" });
    }, { input: 700, output: 150, cacheRead: 2000, costUsd: 0.3 }),
    withUsage(() => ok(reviewed({ previous: [{ id: "CR-1", state: "fixed" }] }), { session: "ses_r2" }), { input: 450, output: 90, costUsd: 0.1 }),
  ]);
}

test("a story with a fix round and a review leaves entries, steps and reviews on the integration branch – nothing anywhere else, nothing twice", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const r = await withFixRound(p);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);

  const file = read(r.integration);
  const modelSteps = story.steps.filter((s) => ["implement", "code-reviewer", "acceptance-tester"].includes(s.step));
  assert.deepEqual(file.entries.map((e) => [e.key, e.phase]), modelSteps.map((s) => [`${RUN}|${s.n}`, s.step === "implement" ? (s.round === 0 ? "implementierung" : "fixes") : `review-${s.step}`]));
  assert.deepEqual(file.entries.map((e) => e.phase), ["implementierung", "review-code-reviewer", "fixes", "review-code-reviewer"]);
  // The tokens of an entry are those of its step – nothing is read from a transcript.
  for (const s of modelSteps) {
    const e = file.entries.find((x) => x.key === `${RUN}|${s.n}`);
    assert.deepEqual([e.tokens.input, e.tokens.output, e.tokens.cacheRead, e.tokens.cacheWrite, e.harnessCostUsd], [s.usage.input, s.usage.output, s.usage.cacheRead, s.usage.cacheWrite, s.usage.costUsd]);
    assert.equal(e.agentMs, s.ms - (s.waitedMs ?? 0));
    assert.equal(e.userWaitMs, 0);
    assert.equal(e.harness, "opencode");
    assert.equal(e.session, s.session);
  }
  assert.equal(file.entries[0].agent, "story-builder");
  assert.deepEqual(file.entries[0].tokens, { input: 1000, output: 200, reasoning: 0, cacheRead: 5000, cacheWrite: 300, cacheWrite1h: 0 });

  // Every step is there, the gates and the merge as well; the merge has the time up to the books.
  assert.deepEqual(file.steps.map((s) => s.n), story.steps.map((s) => s.n));
  assert.deepEqual([...new Set(file.steps.map((s) => s.run))], [RUN]);
  assert.ok(file.steps.some((s) => s.step === "gates") && file.steps.at(-1).step === "merge");
  assert.equal(file.steps.at(-1).result, "merged");

  // The reviews, with the verdict in the reviewer's words (`verdictWords`).
  assert.deepEqual(file.reviews.map((x) => [x.agent, x.verdict, x.blocker, x.major, x.minor, x.question]), [
    ["code-reviewer", "ready-to-merge", 1, 0, 0, 0],
    ["code-reviewer", "ready-to-merge", 0, 0, 0, 0],
  ]);

  // The books are one commit on the integration branch; the story branch never held a metrics file.
  assert.match(sh(r.integration, "show", "--name-only", "--format=%s", "HEAD"), new RegExp(`^ST-001: done\\n[^]*${METRICS}`));
  assert.ok(!sh(p.dir, "ls-tree", "-r", "--name-only", story.branch).includes("docs/stories/metrics/ST-001.json"));
  assert.ok(!existsSync(join(r.integration, "docs/stories/metrics/unassigned.json")), "no pot");
  assert.ok(!sh(p.dir, "log", "--format=%s", BRANCH).includes("metrics"), "no commit of its own");

  // What the books of a resumed run do: the same story, later – the keys are the run and the number of the step.
  const before = readFileSync(join(r.integration, METRICS), "utf8");
  writeStoryMetrics(r.integration, story, RUN, new Date().toISOString(), []);
  assert.equal(readFileSync(join(r.integration, METRICS), "utf8"), before, "nothing is written twice");
  assert.equal(new Set(file.entries.map((e) => e.key)).size, file.entries.length);
  assert.equal(new Set(file.steps.map((s) => `${s.run}|${s.n}`)).size, file.steps.length);
});

test("`commitMetrics: false`: the file goes into the main checkout, the integration branch does not hold it", async () => {
  const p = project();
  write(p.dir, ".gitignore", `${readFileSync(join(p.dir, ".gitignore"), "utf8")}\ndocs/stories/metrics/\n`);
  sh(p.dir, "add", "-A");
  sh(p.dir, "commit", "-q", "-m", "ignore the metrics");
  const r = await launch(p, [builds()]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  assert.ok(existsSync(join(p.dir, METRICS)), "kept in the main checkout");
  assert.ok(!sh(p.dir, "ls-tree", "-r", "--name-only", BRANCH).includes("docs/stories/metrics/ST-001.json"));
  assert.deepEqual(read(p.dir).entries.map((e) => e.phase), ["implementierung"]);
  assert.equal(read(p.dir).steps.at(-1).step, "merge");
});

test("an old metrics file has no `steps`: entries and reviews keep it that way, and steps can be added to it", () => {
  const dir = join(project().scratch, "old");
  const entry = { key: "k1", target: "ST-009", phase: "implementierung", harness: "claude-code", run: "s", session: "s", agent: "main", agentType: "main", model: "m", provider: null, start: "2026-10-01T10:00:00.000Z", end: "2026-10-01T10:05:00.000Z", messages: 1, tokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }, harnessCostUsd: null, agentMs: 1, userWaitMs: 0, recorded: "2026-10-01T10:06:00.000Z" };
  mkdirSync(join(dir, "docs/stories/metrics"), { recursive: true });
  const path = join(dir, "docs/stories/metrics/ST-009.json");
  writeFileSync(path, `${JSON.stringify({ version: 1, target: "ST-009", entries: [entry] })}\n`);

  appendReview(dir, "ST-009", { agent: "code-reviewer", verdict: "ready-to-merge", blocker: 0, major: 0, minor: 1, question: 0, at: "2026-10-01T10:07:00.000Z" });
  assert.equal(readMetricsFile(path).steps, undefined, "a file without steps stays one");
  assert.ok(!readFileSync(path, "utf8").includes('"steps"'));

  const step = { run: "2026-12-15", step: "implement", n: 1, round: 0, harness: "claude", session: "x", model: null, startedAt: "2026-12-15T10:00:00.000Z", ms: 5, usage: null, result: "ready" };
  assert.equal(appendSteps(dir, "ST-009", [step]), 1);
  assert.equal(appendSteps(dir, "ST-009", [{ ...step, ms: 99 }]), 0, "the same run and number");
  // A later write of another kind keeps the steps.
  appendEntries(dir, "ST-009", [{ ...entry, key: "k2" }]);
  appendReview(dir, "ST-009", { agent: "acceptance-tester", verdict: "accepted", blocker: 0, major: 0, minor: 0, question: 0, at: "2026-10-01T10:08:00.000Z" });
  const file = readMetricsFile(path);
  assert.deepEqual(file.steps.map((s) => s.ms), [5]);
  assert.deepEqual([file.entries.length, file.reviews.length], [2, 2]);
});

test("the phase, harness, provider and model of an entry come from the step", () => {
  const base = { n: 3, round: 0, harness: "claude", session: "s", model: "claude-sonnet-5-5", startedAt: "2026-12-15T10:00:00.000Z", ms: 60_000, usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, costUsd: null }, result: "ready" };
  assert.equal(phaseOf({ step: "implement", round: 0 }), "implementierung");
  assert.equal(phaseOf({ step: "implement", round: 2 }), "fixes");
  assert.equal(phaseOf({ step: "acceptance-tester", round: 2 }), "review-acceptance-tester");

  const claude = entryOf({ id: "ST-001" }, "run1", { ...base, step: "code-reviewer" }, "now");
  assert.deepEqual([claude.harness, claude.provider, claude.model, claude.agent, claude.key], ["claude-code", "anthropic", "claude-sonnet-5-5", "code-reviewer", "run1|3"]);
  const opencode = entryOf({ id: "ST-001" }, "run1", { ...base, step: "implement", harness: "opencode", model: "openrouter/some/model", waitedMs: 20_000 }, "now");
  assert.deepEqual([opencode.harness, opencode.provider, opencode.model, opencode.agentMs, opencode.userWaitMs], ["opencode", "openrouter", "some/model", 40_000, 0]);
  assert.equal(opencode.end, "2026-12-15T10:01:00.000Z");
  const none = entryOf({ id: "ST-001" }, "run1", { ...base, step: "implement", model: null, usage: null }, "now");
  assert.deepEqual([none.model, none.provider, none.harnessCostUsd, none.tokens.input], [null, null, null, 0]);
});
