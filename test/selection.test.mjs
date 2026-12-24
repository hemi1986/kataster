import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { marathonStateErrors, planBatch, planWave } from "../.claude/lib/engineering.ts";
import { applyEscalate, applyClaim, newRun, renderSummary } from "../.claude/lib/marathon.ts";
import { limitWarning, parseStoryIds, selectStories } from "../.claude/lib/selection.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const T0 = "2026-11-26T12:00:00.000Z";

// --------------------------------------------------------------------------
// The rule – pure
// --------------------------------------------------------------------------
const s = (id, status = "ready", openDeps = [], feature = null) => ({ id, status, openDeps, feature });
const stories = (...ids) => ({ stories: ids, feature: null });
const feature = (slug) => ({ stories: null, feature: slug });

test("parseStoryIds: a list of IDs, once each, or null", () => {
  assert.deepEqual(parseStoryIds("st-001, ST-002,ST-001"), ["ST-001", "ST-002"]);
  for (const raw of ["", ",", "nope", "ST-001,nope"]) assert.equal(parseStoryIds(raw), null, raw);
});

test("selectStories: a dependency the run would not build refuses the start and is named with its reason", () => {
  const backlog = [s("ST-001"), s("ST-002", "ready", ["ST-001"]), s("ST-003", "ready", ["ST-004", "ST-009"]), s("ST-004", "draft")];
  assert.deepEqual(selectStories(backlog, stories("ST-001", "ST-002")), { ids: ["ST-001", "ST-002"], ready: 2, errors: [], warnings: [] });
  assert.match(selectStories(backlog, stories("ST-002")).errors[0], /^ST-002 depends on ST-001 \(ready, but not selected\) – /);
  const r = selectStories(backlog, stories("ST-003", "ST-004"));
  assert.match(r.errors[0], /^ST-003 depends on ST-004 \(is draft, not ready\), ST-009 \(does not exist\) – /, "selecting a draft does not make it buildable");
  assert.deepEqual(r.warnings, ["ST-004 is draft, not ready – the run leaves it out"]);
  assert.deepEqual(selectStories(backlog, stories("ST-004")).errors, ["none of the selected stories is ready"]);
});

test("selectStories: a feature is its ready stories; closed ones are no news, open ones are", () => {
  const backlog = [s("ST-001", "ready", [], "photos"), s("ST-002", "done", [], "photos"), s("ST-003", "review", [], "photos"), s("ST-004", "ready", [], "other")];
  assert.deepEqual(selectStories(backlog, feature("photos")), { ids: ["ST-001"], ready: 1, errors: [], warnings: ["ST-003 is review, not ready – the run leaves it out"] });
  assert.deepEqual(selectStories(backlog, feature("nope")).errors, ["no story belongs to the feature 'nope'"]);
  assert.deepEqual(selectStories([s("ST-002", "done", [], "photos")], feature("photos")).errors, ["no story of the feature 'photos' is ready"]);
});

test("limitWarning: only when the limit ends the run before the selection is built", () => {
  assert.equal(limitWarning(6, 6), null);
  assert.match(limitWarning(7, 6), /7 stories are selected, but the run starts at most 6/);
});

const story = (id, deps = []) => [id, { path: `/x/${id}.md`, meta: { id, status: "ready", type: "chore", risk: "low", priority: "should", depends_on: deps }, body: "" }];
const run = (only) => newRun({ run: "2026-11-26", branch: "marathon/2026-11-26", base: "main", now: T0, only });

test("planWave and planBatch take nothing outside the selection, also after an escalation", () => {
  const backlog = new Map([story("ST-001"), story("ST-002"), story("ST-003", ["ST-002"]), story("ST-004", ["ST-003"])]);
  const state = run(["ST-002", "ST-003"]);
  const ids = (list) => list.map((x) => x.meta.id);
  assert.deepEqual(ids(planWave(backlog, state, 1).wave.map((w) => w.story)), ["ST-002"]);
  assert.deepEqual(ids(planBatch(backlog, backlog.get("ST-002"), state)), ["ST-002", "ST-003"], "ST-004 is not selected");
  const stuck = applyEscalate(applyClaim(state, { id: "ST-002", branch: "b", type: "chore" }, T0), "ST-002", "blocked", { openQuestions: [], decisions: [], notes: [] }, T0);
  const after = planWave(backlog, stuck, 1);
  assert.deepEqual(after.wave, []);
  assert.deepEqual(after.blocked.map((b) => b.story.meta.id), ["ST-003"]);
  assert.ok(planWave(backlog, null, 1).wave.length, "without a selection nothing changes");
});

test("the state keeps the selection, a broken one is named, and the summary lists it", () => {
  assert.deepEqual(marathonStateErrors(run(["ST-002"])), []);
  assert.equal("only" in run(null), false);
  assert.deepEqual(marathonStateErrors({ ...run(null), only: [] }), ["only must be a list of story IDs"]);
  assert.match(renderSummary(run(["ST-002"]), new Map(), ""), /\*\*Selected stories:\*\* ST-002/);
});

// --------------------------------------------------------------------------
// `marathon-state.ts start-run` in a repository
// --------------------------------------------------------------------------
function repo(backlog) {
  const dir = mkdtempSync(join(tmpdir(), "kataster-selection-"));
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  mkdirSync(join(dir, "docs", "stories"), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"name":"shop"}');
  for (const [id, { status = "ready", deps = [], slug = null }] of Object.entries(backlog)) {
    writeFileSync(join(dir, "docs", "stories", `${id}-demo.md`), `---\nid: ${id}\ntitle: Demo ${id}\ntype: chore\nstatus: ${status}\npriority: should\nrisk: medium\ndepends_on: [${deps.join(", ")}]\n${slug ? `feature: ${slug}\n` : ""}---\n\n## Task\nTidy up.\n\n## Acceptance Criteria\n\n- [ ] Tidied\n`);
  }
  const init = spawnSync(process.execPath, [join(root, "bin", "kataster.mjs"), "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  cpSync(join(root, ".claude", "node_modules", "yaml"), join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const script = (name) => (...args) => {
    const r = spawnSync(process.execPath, [join(dir, ".claude/skills/marathon/scripts", name), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, KATASTER_MARATHON_NOW: T0 } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return { dir, git, ms: script("marathon-state.ts"), planner: script("marathon-plan.ts"), state: join(dir, ".claude/state/marathon.json") };
}

test("start-run --stories and --feature: refuses without a trace, then keeps the selection through a resume", () => {
  const p = repo({ "ST-001": {}, "ST-002": { slug: "photos" }, "ST-003": { deps: ["ST-002"], slug: "photos" }, "ST-004": { status: "draft", slug: "photos" }, "ST-005": { deps: ["ST-001"], slug: "other" } });
  const refused = p.ms("start-run", "--feature", "other");
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /ST-005 depends on ST-001 \(ready, but not selected\)/);
  assert.equal(p.ms("start-run", "--stories", "ST-003").code, 1);
  assert.equal(p.ms("start-run", "--stories", "nope").code, 2);
  assert.equal(p.ms("start-run", "--stories", "ST-002", "--feature", "photos").code, 2);
  assert.equal(existsSync(p.state), false);
  assert.equal(p.git("branch", "--list", "marathon/*"), "");

  const started = p.ms("start-run", "--feature", "photos", "--max-stories", "1");
  assert.equal(started.code, 0, started.out);
  assert.match(started.out, /STORIES {6}only ST-002, ST-003/);
  assert.match(started.out, /WARN {9}ST-004 is draft, not ready/);
  assert.match(started.out, /WARN {9}2 stories are selected, but the run starts at most 1/);
  assert.match(started.out, /NEXT {9}ST-002/, "ST-001 comes first in the backlog and is not selected");
  assert.match(p.planner().out, /NEXT {9}ST-002/);
  assert.equal(p.ms("resume").code, 0);
  assert.deepEqual(JSON.parse(readFileSync(p.state, "utf8")).only, ["ST-002", "ST-003"]);
  assert.equal(p.ms("claim", "ST-001").code, 1);
});
