import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runLimits } from "../.claude/orchestrator/decide.ts";
import { rehearse } from "../.claude/orchestrator/rehearsal.ts";
import { probeRehearsal } from "../.claude/orchestrator/worktree.ts";
import { EVENTS, add, commitAll, story } from "./fixtures/orchestrator/rehearsal.mjs";
import { project, run, sh, write } from "./fixtures/orchestrator/project.mjs";

// The rehearsal against a real checkout: the probe reads the story files and the model, the command prints the text.
// The comparison with a real run is in `orchestrator-rehearsal-real.test.mjs` – it is slow, and one file is as long as its tests.
// --------------------------------------------------------------------------
// The probe
// --------------------------------------------------------------------------
test("probe rehearsal: the open hotspots of a story – by its own ID, by a ref, never a decided one, never HS-1 for HS-12", () => {
  const p = project({ stories: [] });
  write(p.dir, "docs/domain/events.yaml", EVENTS);
  add(p, "ST-001", "own-id", { body: "Cancelling is open, see HS-1." });
  add(p, "ST-002", "by-ref", { body: "Calls CMD-cancel." });
  add(p, "ST-003", "longer-id", { body: "Rounding: HS-12." });
  add(p, "ST-004", "decided", { body: "Reserves stock: HS-2 and CMD-reserve." });
  add(p, "ST-005", "in-frontmatter", { extra: ["touches: [src/x.ts]", "refs: [CMD-cancel]"] });
  add(p, "ST-006", "nothing");
  commitAll(p);
  const r = probeRehearsal(p.dir);
  assert.ok(r.ok, r.detail);
  const asked = (id) => r.probe.hotspots[id].map((h) => h.id);
  assert.deepEqual(asked("ST-001"), ["HS-1"]);
  assert.deepEqual(asked("ST-002"), ["HS-1"]);
  assert.deepEqual(asked("ST-003"), ["HS-12"], "HS-12 does not count as HS-1");
  assert.deepEqual(asked("ST-004"), [], "a decided hotspot is not a question");
  assert.deepEqual(asked("ST-005"), ["HS-1"], "the whole file counts, frontmatter included");
  assert.deepEqual(asked("ST-006"), []);
  assert.deepEqual(r.probe.hotspots["ST-001"], [{ id: "HS-1", question: "Who may cancel a paid order? Nobody has decided" }], "the first sentence of the question");
});

test("probe rehearsal: no events.yaml means no hotspots; the status of every story is there, ready or not", () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}]] });
  write(p.dir, "docs/stories/ST-002-draft-thing.md", story("ST-002", "draft-thing").replace("status: ready", "status: draft"));
  commitAll(p);
  const r = probeRehearsal(p.dir);
  assert.ok(r.ok, r.detail);
  assert.deepEqual(r.probe.hotspots, { "ST-001": [] });
  assert.deepEqual(r.probe.status, { "ST-001": "ready", "ST-002": "draft" });
  assert.deepEqual(r.probe.entries.map((e) => e.id), ["ST-001"]);
});

test("probe rehearsal: the criteria are the scenario titles, then every checklist item as written – the (human) marker stays", () => {
  const p = project({ stories: [] });
  add(p, "ST-001", "tidy", { criteria: ["The helper is extracted", "(human) Check it on two devices", "The notes are updated"] });
  write(p.dir, "docs/stories/ST-002-place-a-booking.md", story("ST-002", "place-a-booking", { type: "domain" }).replace(
    /## Acceptance Criteria[\s\S]*$/,
    "## Acceptance Criteria\n\nScenario: A free slot is booked\n  Given a free slot\n  When it is booked\n  Then it is taken\n\nScenario: A taken slot is refused\n  Given a taken slot\n  When it is booked\n  Then it is refused\n",
  ));
  commitAll(p);
  const r = probeRehearsal(p.dir);
  assert.ok(r.ok, r.detail);
  assert.deepEqual(r.probe.details["ST-001"], {
    file: "docs/stories/ST-001-tidy.md",
    criteria: ["The helper is extracted", "(human) Check it on two devices", "The notes are updated"],
  });
  assert.deepEqual(r.probe.details["ST-002"].criteria, ["A free slot is booked", "A taken slot is refused"]);
});

test("probe rehearsal: a checkout the probe cannot read is an error with the reason, not a crash", () => {
  const p = project();
  write(p.dir, "docs/domain/events.yaml", "hotspots: [");
  const r = probeRehearsal(p.dir);
  assert.ok(r.ok, "an unparsable model counts as missing, like everywhere else");
  assert.deepEqual(r.probe.hotspots, { "ST-001": [] });
  assert.equal(probeRehearsal(join(p.scratch, "nowhere")).ok, false);
});

// --------------------------------------------------------------------------
// The command
// --------------------------------------------------------------------------
test("kataster staffellauf --dry-run: the whole chain, what it leaves, the open questions – exit 0, and nothing is created", () => {
  const p = project({ stories: [] });
  write(p.dir, "docs/domain/events.yaml", EVENTS);
  add(p, "ST-001", "first-step", { body: "See HS-1." });
  add(p, "ST-002", "second-step", { dependsOn: ["ST-001"] });
  add(p, "ST-003", "third-step", { dependsOn: ["ST-002"] });
  add(p, "ST-004", "waits-for-draft", { dependsOn: ["ST-009"] });
  write(p.dir, "docs/stories/ST-009-not-yet.md", story("ST-009", "not-yet").replace("status: ready", "status: draft"));
  commitAll(p);
  const before = { head: sh(p.dir, "rev-parse", "HEAD"), index: sh(p.dir, "ls-files", "-s"), refs: sh(p.dir, "for-each-ref") };
  const status = sh(p.dir, "status", "--porcelain");

  const r = run(p, ["--dry-run"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const out = r.stdout.split("\n");
  assert.equal(out[0], "Order the stories would be built in, if each of them ends done:");
  assert.match(out[1], /^ {2}1\. ST-001 {2}first step {2}\[chore, lane fast\]/);
  assert.match(out[2], /^ {2}2\. ST-002 {2}second step/);
  assert.match(out[3], /^ {2}3\. ST-003 {2}third step/);
  assert.doesNotMatch(r.stdout, /– waits for/);
  assert.match(r.stdout, /The run would end there: nothing-left – no story is left that can start/);
  assert.match(r.stdout, /Not built by this run:\n {2}ST-004 {2}waits for ST-009 \(draft\)/);
  assert.match(r.stdout, /Open questions in the model – a builder may not decide them and could stop there:\n {2}ST-001 {2}HS-1: Who may cancel a paid order/);
  assert.match(r.stdout, /The order is the serial one: with --parallel/);
  assert.match(r.stdout, /The base is not verified by --dry-run/);

  assert.equal(sh(p.dir, "branch", "--list", "staffellauf/*"), "", "no branch");
  assert.ok(!existsSync(p.worktrees) && !existsSync(join(p.scratch, ".shop-worktrees")), "no worktree");
  assert.ok(!existsSync(join(p.dir, ".claude", "state", "orchestrator")), "no run state");
  assert.equal(sh(p.dir, "status", "--porcelain"), status, "no file changed");
  assert.deepEqual({ head: sh(p.dir, "rev-parse", "HEAD"), index: sh(p.dir, "ls-files", "-s"), refs: sh(p.dir, "for-each-ref") }, before, "HEAD, index and refs are as they were");
});

test("kataster staffellauf --dry-run --max-stories and --stories play the run's own limits", () => {
  const p = project({ stories: [["ST-001", "story-one", {}], ["ST-002", "story-two", {}], ["ST-003", "story-three", {}]] });
  const limited = run(p, ["--dry-run", "--max-stories", "2"]);
  assert.equal(limited.status, 0, `${limited.stdout}${limited.stderr}`);
  assert.match(limited.stdout, /2\. ST-002/);
  assert.doesNotMatch(limited.stdout, /3\. ST-003/);
  assert.match(limited.stdout, /The run would end there: max-stories – the run has started 2 stories \(limit 2\)/);
  assert.match(limited.stdout, /Not built by this run:\n {2}ST-003 {2}after the stop/);

  const named = run(p, ["--dry-run", "--stories", "ST-003,ST-007"]);
  assert.equal(named.status, 0, `${named.stdout}${named.stderr}`);
  assert.match(named.stdout, /1\. ST-003/);
  assert.doesNotMatch(named.stdout, /ST-002/);
  assert.match(named.stdout, /ST-007 {2}does not exist/);

  const budget = run(p, ["--dry-run", "--budget-usd", "3"]);
  assert.match(budget.stdout, /The budget \(\$3\) cannot be predicted/);
  assert.match(budget.stdout, /3\. ST-003/, "a budget does not shorten the order");
  assert.equal(sh(p.dir, "branch", "--list", "staffellauf/*"), "");
});

test("kataster staffellauf --dry-run without a ready story says so", () => {
  const p = project({ stories: [] });
  const r = run(p, ["--dry-run"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^ {2}\(no ready story\)$/m);
  assert.match(r.stdout, /The run would end there: nothing-left/);
  assert.doesNotMatch(r.stdout, /Not built|Open questions/);
});

test("a feature with two stories and its closing story: the closing story stands last", () => {
  const p = project({ stories: [] });
  add(p, "ST-001", "feature-check", { type: "feature-check", feature: "checkout" });
  add(p, "ST-002", "pay-order", { feature: "checkout" });
  add(p, "ST-003", "ship-order", { feature: "checkout" });
  commitAll(p);
  const probed = probeRehearsal(p.dir);
  assert.ok(probed.ok, probed.detail);
  const check = probed.probe.entries.find((e) => e.id === "ST-001");
  assert.deepEqual(check.openDeps, ["ST-002", "ST-003"], "the probe derives them like for any other story");
  const r = rehearse({ probe: probed.probe, only: null, limits: runLimits(p.config.limits) });
  assert.deepEqual(r.order.map((e) => e.id), ["ST-002", "ST-003", "ST-001"]);
  assert.equal(r.order[2].lane, "full", "a closing story is always the full lane");
  assert.deepEqual(r.left, []);
  const cli = run(p, ["--dry-run"]);
  assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
  assert.match(cli.stdout, /3\. ST-001 {2}feature check {2}\[feature-check, lane full\]/);
});
