import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_ORCHESTRATOR_CONFIG } from "../.claude/orchestrator/config.ts";
import { nextEntry, runLimits } from "../.claude/orchestrator/decide.ts";
import { rehearse, renderPlan, renderRehearsal } from "../.claude/orchestrator/rehearsal.ts";
import { humanItems } from "../.claude/lib/engineering.ts";
import { EVENTS, add, commitAll } from "./fixtures/orchestrator/rehearsal.mjs";
import { project, run, sh, write } from "./fixtures/orchestrator/project.mjs";

// Stories that need a person (`(human)`, I3) and the run plan as Markdown. The pure parts need no project and no git;
// the command is run against a real checkout. A real run over the fake harness is in `orchestrator-human-run.test.mjs`.
const LIMITS = DEFAULT_ORCHESTRATOR_CONFIG.limits;
const entry = (id, over = {}) => ({
  id, title: `story ${id}`, type: "chore", status: "ready", lane: "fast", aggregate: null, feature: null, touches: [], openDeps: [], branch: id.toLowerCase(), human: [], ...over,
});
const probe = (entries, others = {}, hotspots = {}) => ({
  entries,
  status: { ...Object.fromEntries(entries.map((e) => [e.id, "ready"])), ...others },
  hotspots: Object.fromEntries(entries.map((e) => [e.id, hotspots[e.id] ?? []])),
  details: Object.fromEntries(entries.map((e) => [e.id, { file: `docs/stories/${e.id}-x.md`, criteria: [`${e.id} does it`] }])),
});
const play = (p, { only = null, limits = LIMITS } = {}) => rehearse({ probe: p, only, limits });
const why = (r, id) => r.left.find((l) => l.id === id)?.why;
const withItems = (...items) => ({ body: `## Task\nx\n\n## Acceptance Criteria\n\n${items.map((i) => `- ${i}`).join("\n")}\n` });

// --------------------------------------------------------------------------
// The marker
// --------------------------------------------------------------------------
test("humanItems: the marker in any case, ticked or not, without the marker – and nothing else", () => {
  assert.deepEqual(humanItems(withItems("[ ] (human) Check the layout on two devices", "[ ] Write the code")), ["Check the layout on two devices"]);
  assert.deepEqual(humanItems(withItems("[ ] (HUMAN) Read the licence", "[x] (Human)   Sign the contract")), ["Read the licence", "Sign the contract"], "capitals, ticked");
  assert.deepEqual(humanItems(withItems("[ ] Check (human) the layout")), [], "in the middle of an item it does not count");
  assert.deepEqual(humanItems(withItems("[ ] (human)", "[ ] (human)   ", "[ ] (human)text")), [], "without text it does not count");
  assert.deepEqual(humanItems(withItems("[ ] Check the layout", "[ ] A (human) is needed")), [], "no guessing from the words");
});

test("nextEntry never hands out a story with the marker, and the stories that depend on it keep waiting", () => {
  const entries = [entry("ST-001", { human: ["Check on a device"] }), entry("ST-002", { openDeps: ["ST-001"] }), entry("ST-003")];
  assert.equal(nextEntry(entries, new Set(), null).id, "ST-003");
  assert.equal(nextEntry(entries, new Set(["ST-003"]), null), null);
  assert.equal(nextEntry(entries, new Set(), ["ST-001"]), null, "also when --stories names it");
});

// --------------------------------------------------------------------------
// The rehearsal
// --------------------------------------------------------------------------
test("the rehearsal leaves a story with the marker, says why, and does not play what depends on it", () => {
  const p = probe([entry("ST-001", { human: ["Read the licence of the map data"] }), entry("ST-002", { openDeps: ["ST-001"] }), entry("ST-003")]);
  const r = play(p);
  assert.deepEqual(r.order.map((e) => e.id), ["ST-003"]);
  assert.equal(why(r, "ST-001"), "needs a person: Read the licence of the map data");
  assert.equal(why(r, "ST-002"), "waits for ST-001 (needs a person)");
  assert.deepEqual(r.stop, { reason: "nothing-left", detail: "no story is left that can start" });
});

test("needs a person: the first item, `(+n more)` for the others, and before `waits for`", () => {
  const one = play(probe([entry("ST-001", { human: ["A", "B", "C"] }), entry("ST-002", { human: ["D", "E"], openDeps: ["ST-001", "ST-009"] })], { "ST-009": "draft" }));
  assert.equal(why(one, "ST-001"), "needs a person: A (+2 more)");
  assert.equal(why(one, "ST-002"), "needs a person: D (+1 more)");
  assert.equal(why(play(probe([entry("ST-001", { human: ["Only one"] })])), "ST-001"), "needs a person: Only one");
});

test("--stories: a named story with the marker is not built; a dependency with it outside --stories says needs a person first", () => {
  const p = probe([entry("ST-001", { human: ["Check"] }), entry("ST-002", { openDeps: ["ST-001", "ST-005"] }), entry("ST-005", { human: ["Sign"] }), entry("ST-006")]);
  const named = play(p, { only: ["ST-001", "ST-006"] });
  assert.deepEqual(named.order.map((e) => e.id), ["ST-006"]);
  assert.equal(why(named, "ST-001"), "needs a person: Check");
  const outside = play(p, { only: ["ST-002", "ST-006"] });
  assert.equal(why(outside, "ST-002"), "waits for ST-001 (needs a person), ST-005 (needs a person)", "not `(not in --stories)`");
  const plain = play(probe([entry("ST-001"), entry("ST-002", { openDeps: ["ST-001"] })]), { only: ["ST-002"] });
  assert.equal(why(plain, "ST-002"), "waits for ST-001 (not in --stories)", "unchanged without the marker");
});

test("the text of --dry-run lists the story as not built", () => {
  const p = probe([entry("ST-001", { human: ["Check"] }), entry("ST-002")]);
  const lines = renderRehearsal(play(p), { probe: p, only: null, limits: LIMITS });
  assert.deepEqual(lines.slice(-2), ["Not built by this run:", "  ST-001  needs a person: Check"]);
});

// --------------------------------------------------------------------------
// The plan
// --------------------------------------------------------------------------
test("renderPlan: the whole document, once", () => {
  const p = probe(
    [
      entry("ST-004", { title: "Open the calendar", type: "domain", lane: "full" }),
      entry("ST-001", { title: "Place a booking", type: "domain", lane: "full", openDeps: ["ST-004"], touches: ["src/bookings/**"] }),
      entry("ST-007", { title: "Check the licence", human: ["Read the licence of the map data"] }),
      entry("ST-008", { title: "Later one" }),
    ],
    {},
    { "ST-001": [{ id: "HS-12", question: "Who may cancel a paid booking?" }] },
  );
  p.details["ST-004"] = { file: "docs/stories/ST-004-open-the-calendar.md", criteria: ["Days are shown"] };
  p.details["ST-001"] = { file: "docs/stories/ST-001-place-a-booking.md", criteria: ["A free slot is booked", "A taken slot is refused"] };
  const limits = runLimits(LIMITS, { maxStories: 2 });
  const r = play(p, { limits });
  assert.deepEqual(renderPlan(r, { probe: p, only: null, limits }), [
    "# Run plan",
    "",
    "Rehearsal of `kataster staffellauf`. The order holds only if each story ends done.",
    "",
    "## Stories in order",
    "",
    "### 1. ST-004 – Open the calendar",
    "",
    "- File: [docs/stories/ST-004-open-the-calendar.md](docs/stories/ST-004-open-the-calendar.md)",
    "- Type: domain, lane full",
    "- Criteria:",
    "  - Days are shown",
    "",
    "### 2. ST-001 – Place a booking",
    "",
    "- File: [docs/stories/ST-001-place-a-booking.md](docs/stories/ST-001-place-a-booking.md)",
    "- Type: domain, lane full",
    "- Waits for: ST-004",
    "- Touches: src/bookings/**",
    "- Open question: HS-12 – Who may cancel a paid booking?",
    "- Criteria:",
    "  - A free slot is booked",
    "  - A taken slot is refused",
    "",
    "## Where the run would end",
    "",
    "max-stories – the run has started 2 stories (limit 2)",
    "",
    "## Not built by this run",
    "",
    "- ST-007 – needs a person: Read the licence of the map data",
    "- ST-008 – after the stop",
    "",
    "## What to check by reading",
    "",
    "- Can each criterion hold when its story is built, or does it need a story that comes later?",
    "- Does a story use something another one builds, without `depends_on`?",
    "- Do two stories, or a story and an ADR, contradict each other?",
    "- Is there work only a person can do? Mark its checklist item with `(human)`.",
  ]);
});

test("renderPlan: an empty order says None., the budget stands under the end, the same checkout gives the same text", () => {
  const p = probe([], { "ST-001": "draft" });
  const limits = runLimits(LIMITS, { budgetUsd: 5 });
  const r = play(p, { limits });
  const a = renderPlan(r, { probe: p, only: null, limits });
  assert.deepEqual(a.slice(4, 8), ["## Stories in order", "", "None.", ""]);
  assert.deepEqual(a.slice(8, 13), ["## Where the run would end", "", "nothing-left – no story is left that can start", "", "The budget ($5) cannot be predicted: a real run may end earlier."]);
  assert.ok(!a.includes("## Not built by this run"));
  assert.deepEqual(renderPlan(play(p, { limits }), { probe: p, only: null, limits }), a);
});

// --------------------------------------------------------------------------
// The command
// --------------------------------------------------------------------------
const checkout = () => {
  const p = project({ stories: [] });
  write(p.dir, "docs/domain/events.yaml", EVENTS);
  add(p, "ST-001", "first-step", { body: "See HS-1.", criteria: ["The helper is extracted", "(human) Check it on two devices"] });
  add(p, "ST-002", "second-step", { dependsOn: ["ST-001"] });
  add(p, "ST-003", "free-step");
  commitAll(p);
  return p;
};

test("kataster staffellauf --dry-run --markdown: stdout is only the document, no file changes, the marker story is left out", () => {
  const p = checkout();
  const status = sh(p.dir, "status", "--porcelain");
  const head = sh(p.dir, "rev-parse", "HEAD");
  const r = run(p, ["--dry-run", "--markdown"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(r.stdout.startsWith("# Run plan\n"), r.stdout);
  assert.match(r.stdout, /### 1\. ST-003 – free step\n\n- File: \[docs\/stories\/ST-003-free-step\.md\]\(docs\/stories\/ST-003-free-step\.md\)/);
  assert.match(r.stdout, /### 1\. ST-003 – free step\n[\s\S]*?- Criteria:\n {2}- The helper is extracted\n {2}- The notes are updated\n/);
  assert.match(r.stdout, /- ST-001 – needs a person: Check it on two devices\n- ST-002 – waits for ST-001 \(needs a person\)/);
  assert.doesNotMatch(r.stdout, /Conflict keys|The base is not verified|Order the stories would be built/);
  assert.equal(r.stdout.endsWith("\n"), true);
  assert.equal(sh(p.dir, "status", "--porcelain"), status);
  assert.equal(sh(p.dir, "rev-parse", "HEAD"), head);
  assert.ok(!existsSync(p.worktrees));
});

test("kataster staffellauf --dry-run without --markdown names the story as not built", () => {
  const r = run(checkout(), ["--dry-run"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.doesNotMatch(r.stdout, /# Run plan/);
  assert.match(r.stdout, /Not built by this run:\n {2}ST-001 {2}needs a person: Check it on two devices\n {2}ST-002 {2}waits for ST-001 \(needs a person\)/);
});

test("kataster staffellauf --markdown without --dry-run is wrong use, exit 2, nothing on stdout", () => {
  const p = checkout();
  for (const args of [["--markdown"], ["--check", "--markdown"]]) {
    const r = run(p, args);
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /--markdown goes with --dry-run/);
  }
});

test("kataster staffellauf --dry-run --markdown: an error before the plan writes nothing to stdout", () => {
  const p = checkout();
  write(p.dir, ".claude/state/marathon.json", JSON.stringify({ run: "2026-12-01", status: "running" }));
  const r = run(p, ["--dry-run", "--markdown"]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /the story marathon 2026-12-01 is running/);
});
