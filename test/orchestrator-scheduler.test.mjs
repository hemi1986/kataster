import assert from "node:assert/strict";
import { test } from "node:test";
import { nextEntry } from "../.claude/orchestrator/decide.ts";
import { Mutex } from "../.claude/orchestrator/mutex.ts";
import { ANY, conflictKeys, heldStories, overlaps, pickNext, pickResumed, touchDeviations, waitingStories } from "../.claude/orchestrator/scheduler.ts";

// --------------------------------------------------------------------------
// T16: conflict keys, overlaps, the choice of the next story
// --------------------------------------------------------------------------
const entry = (id, over = {}) => ({
  id, title: id, type: "domain", status: "ready", lane: "fast", aggregate: null, feature: null, touches: ["src/" + id.toLowerCase() + "/**"],
  openDeps: [], branch: id.toLowerCase(), human: [], ...over,
});

test("conflictKeys: the aggregate and every path; no touches (missing or empty) and a tech task run alone", () => {
  assert.deepEqual(conflictKeys({ type: "domain", aggregate: "AGG-001", touches: ["src/orders/**", "src/shared/money.ts"] }), ["AGG-001", "src/orders/**", "src/shared/money.ts"]);
  assert.deepEqual(conflictKeys({ type: "domain", aggregate: null, touches: ["src/orders/**"] }), ["src/orders/**"]);
  assert.deepEqual(conflictKeys({ type: "domain", aggregate: "AGG-001", touches: [] }), [ANY], "touches: [] is the template's – it says nothing");
  assert.deepEqual(conflictKeys({ type: "chore", aggregate: null, touches: [] }), [ANY]);
  assert.deepEqual(conflictKeys({ type: "tech-task", aggregate: null, touches: ["src/a/**"] }), [ANY], "a tech task runs alone whatever it names");
  assert.deepEqual(conflictKeys({ type: "domain", aggregate: "AGG-001", touches: ["AGG-001"] }), ["AGG-001"], "no key twice");
});

const OVERLAP = [
  // [a, b, overlap, why]
  [["*"], ["src/a/**"], true, "* meets everything"],
  [["src/a/**"], ["*"], true, "…from either side"],
  [["AGG-001"], ["AGG-001"], true, "the same aggregate"],
  [["AGG-001"], ["AGG-002"], false, "another aggregate"],
  [["AGG-001"], ["src/a/**"], false, "an aggregate is no path"],
  [["src/a/**"], ["src/a/**"], true, "the same glob"],
  [["src/a/**"], ["src/b/**"], false, "two directories"],
  [["src/a/**"], ["src/a/b/**"], true, "one below the other"],
  [["src/a/b/**"], ["src/a/**"], true, "…the other way round"],
  [["src/a/x.ts"], ["src/a/**"], true, "a file in the directory"],
  [["src/a/x.ts"], ["src/a/y.ts"], false, "two files"],
  [["src/a/x.ts"], ["src/a/x.ts"], true, "the same file"],
  [["src/a/**"], ["src/ab/**"], false, "a prefix of the name is no overlap: the compare is at a `/`"],
  [["src/ord*/x.ts"], ["src/orders/y.ts"], true, "the fixed part ends at the last `/` before the wildcard"],
  [["**/*.ts"], ["src/a/x.ts"], true, "an empty fixed part meets everything"],
  [["src/**/x.ts"], ["lib/x.ts"], false, "different roots"],
  [["src/a"], ["src/a/b.ts"], true, "a directory written without a glob"],
  [["src/a/**", "src/b/**"], ["lib/**", "src/b/x.ts"], true, "one pair is enough"],
  [["src/a/**", "src/b/**"], ["lib/**", "docs/**"], false, "no pair"],
  [[], ["src/a/**"], false, "nothing held"],
];
test("overlaps: a table", () => {
  for (const [a, b, expected, why] of OVERLAP) {
    assert.equal(overlaps(a, b), expected, `${a} / ${b}: ${why}`);
    assert.equal(overlaps(b, a), expected, `${b} / ${a}: ${why}`);
  }
});

const run = (id, keys) => ({ id, conflictKeys: keys });
const pick = (over) => pickNext({ entries: [], waiting: [], running: [], taken: new Set(), only: null, parallel: 3, ...over });

test("pickNext with nothing running is the first story of the backlog that may start – what nextEntry says", () => {
  const entries = [entry("ST-001", { openDeps: ["ST-009"] }), entry("ST-002", { human: ["check the colour"] }), entry("ST-003"), entry("ST-004")];
  assert.equal(pick({ entries }).entry.id, "ST-003");
  assert.equal(pick({ entries, taken: new Set(["ST-003"]) }).entry.id, "ST-004");
  assert.equal(pick({ entries, only: ["ST-004"] }).entry.id, "ST-004");
  assert.equal(pick({ entries, only: ["ST-001"] }), null, "an open dependency");
  assert.equal(pick({ entries, only: ["ST-002"] }), null, "a (human) item");
  assert.equal(pick({ entries: [] }), null);
  for (const [taken, only] of [[new Set(), null], [new Set(["ST-003"]), null], [new Set(), ["ST-004"]], [new Set(), ["ST-001"]]]) {
    assert.equal(nextEntry(entries, taken, only)?.id ?? null, pick({ entries, taken, only })?.entry.id ?? null);
  }
});

test("pickNext: a story that overlaps with a running one waits and a later one passes; nothing starts when the run is full", () => {
  const entries = [entry("ST-001", { touches: ["src/a/**"] }), entry("ST-002", { touches: ["src/b/**"] })];
  assert.equal(pick({ entries, running: [run("ST-009", ["src/a/x.ts"])] }).entry.id, "ST-002");
  assert.equal(pick({ entries, running: [run("ST-009", ["src/a/x.ts"]), run("ST-008", ["src/b/**"])] }), null);
  assert.equal(pick({ entries, running: [run("ST-009", ["lib/**"])] }).entry.id, "ST-001");
  assert.equal(pick({ entries, parallel: 1, running: [run("ST-009", ["lib/**"])] }), null, "--parallel 1: one at a time");
  assert.equal(pick({ entries, running: [run("ST-009", [])] }), null, "a running story without keys is taken for `*`");
});

test("pickNext: a story of the run that is `planned` again goes before every new one – and through the scheduler as well", () => {
  const entries = [entry("ST-001", { touches: ["src/a/**"] })];
  const waiting = [run("ST-005", ["src/b/**"])];
  assert.deepEqual(pick({ entries, waiting, taken: new Set(["ST-005"]) }), { kind: "waiting", id: "ST-005", passed: new Map() });
  const held = pick({ entries, waiting, taken: new Set(["ST-005"]), running: [run("ST-009", ["src/b/x.ts"])] });
  assert.equal(held.entry.id, "ST-001", "it overlaps with a running story, so the new one passes it");
});

test("pickNext: a story with `*` waits until nothing runs; later ones may pass it, `parallel` times at most", () => {
  const entries = [entry("ST-001", { touches: [] }), entry("ST-002"), entry("ST-003"), entry("ST-004"), entry("ST-005")];
  assert.equal(pick({ entries }).entry.id, "ST-001", "nothing runs: it starts");
  let passed = new Map();
  const running = [run("ST-009", ["lib/**"])];
  const taken = new Set(["ST-009"]);
  for (const id of ["ST-002", "ST-003"]) {
    const next = pick({ entries, running, taken, passed, parallel: 2 });
    assert.equal(next.entry.id, id);
    passed = next.passed;
    taken.add(id);
  }
  assert.equal(passed.get("ST-001"), 2);
  assert.equal(pick({ entries, running, taken, passed, parallel: 2 }), null, "passed twice: nothing starts in front of it any more");
  assert.equal(pick({ entries, running: [], taken, passed, parallel: 2 }).entry.id, "ST-001", "and when nothing runs it starts");
});

/** A small generator with a fixed seed. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const POOL = ["src/a/**", "src/a/x.ts", "src/b/**", "src/b/c/**", "src/c/y.ts", "lib/**", "AGG-001", "AGG-002", "docs/**", "**/*.md"];

test("200 random backlogs: running stories never overlap, every story starts, a story with `*` is passed at most `parallel` times", () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const rand = random(seed);
    const parallel = 1 + Math.floor(rand() * 4);
    const size = 3 + Math.floor(rand() * 8);
    const entries = Array.from({ length: size }, (_, i) => {
      const touches = rand() < 0.2 ? [] : Array.from({ length: 1 + Math.floor(rand() * 3) }, () => POOL[Math.floor(rand() * POOL.length)]).filter((k) => !k.startsWith("AGG-"));
      const aggregate = rand() < 0.4 ? POOL[6 + Math.floor(rand() * 2)] : null;
      return entry(`ST-${String(i + 1).padStart(3, "0")}`, { touches, aggregate, type: rand() < 0.1 ? "tech-task" : "domain" });
    });
    const order = new Map(entries.map((e, i) => [e.id, i]));
    const running = [];
    const taken = new Set();
    const overtaken = new Map();
    let passed = new Map();
    let rounds = 0;
    while (taken.size < size) {
      assert.ok(++rounds < 1000, `seed ${seed}: stuck`);
      for (;;) {
        const next = pickNext({ entries, waiting: [], running, taken, only: null, parallel, passed });
        if (!next) break;
        const keys = conflictKeys(next.entry);
        for (const r of running) assert.equal(overlaps(r.conflictKeys, keys), false, `seed ${seed}: ${next.entry.id} started beside ${r.id}`);
        assert.ok(running.length < parallel, `seed ${seed}: more than ${parallel} at once`);
        for (const e of entries) {
          if (!taken.has(e.id) && order.get(e.id) < order.get(next.entry.id) && conflictKeys(e).includes(ANY)) overtaken.set(e.id, (overtaken.get(e.id) ?? 0) + 1);
        }
        passed = next.passed;
        running.push({ id: next.entry.id, conflictKeys: keys });
        taken.add(next.entry.id);
      }
      assert.ok(running.length, `seed ${seed}: nothing runs and nothing can start – a story starves`);
      running.splice(Math.floor(rand() * running.length), 1);
    }
    for (const [id, n] of overtaken) assert.ok(n <= parallel, `seed ${seed}: ${id} was passed ${n} times (parallel ${parallel})`);
  }
});

test("touchDeviations: what a story changed outside its touches – generated files and its own file do not count", () => {
  const changed = ["src/orders/a.ts", "src/shared/money.ts", "docs/stories/BACKLOG.md", "docs/architecture/repo-map.json", "docs/reviews/ST-007-code.md", "docs/stories/metrics/ST-007.json", "docs/stories/ST-007-pay.md", "docs/stories/ST-008-other.md", "src/orders-x/b.ts"];
  assert.deepEqual(touchDeviations(changed, ["src/orders/**"], "ST-007"), ["src/shared/money.ts", "docs/stories/ST-008-other.md", "src/orders-x/b.ts"]);
  assert.deepEqual(touchDeviations(changed, ["src/orders", "src/shared/money.ts", "src/orders-x/**", "docs/stories/ST-008-other.md"], "ST-007"), [], "a directory without a glob covers what is below it");
  assert.deepEqual(touchDeviations(changed, [], "ST-007"), [], "no touches: nothing to compare with");
});

test("Mutex: one at a time in the order they came; a wait that is cut short gets nothing and leaves the queue", async () => {
  const lock = new Mutex();
  const order = [];
  const first = await lock.acquire();
  assert.equal(lock.busy, true);
  const abort = new AbortController();
  const waits = [
    lock.acquire().then((release) => { order.push("b"); release(); }),
    lock.acquire(abort.signal).then((release) => order.push(release === null ? "cut" : "c")),
    lock.acquire().then((release) => { order.push("d"); release(); }),
  ];
  abort.abort();
  first();
  await Promise.all(waits);
  assert.deepEqual(order, ["cut", "b", "d"]);
  assert.equal(lock.busy, false);
  assert.equal(await lock.acquire(AbortSignal.abort()), null, "a signal that fired already");
  assert.equal((await lock.run(() => 7)).value, 7);
  assert.equal(lock.busy, false);
  await assert.rejects(lock.run(() => { throw new Error("x"); }), /x/);
  assert.equal(lock.busy, false, "the lock is released when the work throws");
});

test("pickResumed: the first story under way that overlaps with none that runs and whose slot is free; no keys count as `*`", () => {
  const s = (id, slot, keys) => ({ id, slot, conflictKeys: keys });
  const running = [{ id: "ST-009", conflictKeys: ["src/a/**"] }];
  assert.equal(pickResumed([s("ST-001", 0, ["src/a/**"]), s("ST-002", 1, ["src/b/**"])], running, [0]).id, "ST-002", "the first overlaps with a runner");
  assert.equal(pickResumed([s("ST-001", 0, ["src/b/**"]), s("ST-002", 1, ["src/c/**"])], running, [0]).id, "ST-002", "its slot is taken");
  assert.equal(pickResumed([s("ST-001", 0, ["src/b/**"])], running, [0]), null, "the slot never changes");
  assert.equal(pickResumed([s("ST-001", 1, [])], running, [0]), null, "no keys: `*` meets the runner");
  assert.equal(pickResumed([s("ST-001", 1, [])], [], [0]).id, "ST-001", "nothing runs");
  assert.equal(pickResumed([s("ST-001", null, ["src/b/**"])], running, [0]).id, "ST-001", "a story without a slot takes a free one");
  assert.equal(pickResumed([s("ST-001", 0, ["src/b/**"])], [{ id: "ST-009", conflictKeys: [] }], []), null, "a runner without keys holds `*`");
});

// --------------------------------------------------------------------------
// Protected changes: held stories and the stories that wait
// --------------------------------------------------------------------------
const proposing = (id, ...paths) => ({ id, proposals: [{ paths }] });

test("heldStories: the story file another story proposes to change, by its ID – never the proposer's own", () => {
  const held = heldStories({
    "ST-001": proposing("ST-001", "CONTEXT.md", "docs/stories/ST-002-check-stock.md", "docs/stories/st-003.md", "docs/stories/ST-001-own.md"),
    "ST-005": proposing("ST-005", "docs/stories/ST-002-check-stock.md", "docs/stories/README.md", "docs/stories/OPEN_QUESTIONS.md"),
    "ST-006": { id: "ST-006" },
  });
  assert.deepEqual([...held], [["ST-002", "ST-001"], ["ST-003", "ST-001"]], "the first proposer is named; BACKLOG, README and the like are no story");
  assert.deepEqual([...heldStories({})], []);
});

test("pickNext: a held story starts in no run – neither a new one nor one that waits – and what is behind it can start", () => {
  const entries = [entry("ST-001"), entry("ST-002"), entry("ST-003")];
  const base = { entries, waiting: [], running: [], taken: new Set(), only: null, parallel: 2 };
  assert.equal(pickNext({ ...base, held: new Set(["ST-001"]) }).entry.id, "ST-002");
  assert.equal(pickNext({ ...base, held: new Set(["ST-001", "ST-002", "ST-003"]) }), null);
  const waiting = [{ id: "ST-009", conflictKeys: ["src/nine/**"] }];
  assert.equal(pickNext({ ...base, waiting, held: new Set(["ST-009"]) }).entry.id, "ST-001");
  assert.equal(pickNext({ ...base, waiting }).id, "ST-009", "without a hold it goes first");
});

const stored = (phase, kind = null) => ({ id: "x", title: "t", phase, blocked: kind ? { kind } : null });
const ready = (id, ...openDeps) => ({ id, title: `title ${id}`, openDeps, human: [] });

test("waitingStories: ready stories behind a blocked or a held story, with the story at the root of the chain", () => {
  const waiting = waitingStories({
    entries: [ready("ST-002", "ST-001"), ready("ST-003", "ST-002"), ready("ST-004"), ready("ST-005", "ST-009"), ready("ST-006"), ready("ST-007", "ST-006"), { ...ready("ST-008", "ST-001"), human: ["Look at it"] }],
    stories: { "ST-001": { ...stored("blocked", "question"), id: "ST-001" } },
    held: new Map([["ST-006", "ST-010"]]),
    only: null,
  });
  assert.deepEqual(waiting.map((w) => [w.id, w.why]), [
    ["ST-002", "waits for ST-001 (blocked: question)"],
    ["ST-003", "waits for ST-001 (blocked: question), through ST-002"],
    ["ST-006", "held: ST-010 proposes a change to it"],
    ["ST-007", "waits for ST-006 (held: ST-010 proposes a change to it)"],
  ]);
  assert.equal(waiting[0].title, "title ST-002");
});

test("waitingStories: a limit alone is not waiting; `only` narrows the selection; a held story the run has as planned counts; a cycle ends", () => {
  const none = waitingStories({ entries: [ready("ST-004"), ready("ST-005", "ST-099")], stories: {}, held: new Map(), only: null });
  assert.deepEqual(none, [], "a dependency that is neither blocked nor held is no reason");
  const only = waitingStories({ entries: [ready("ST-002", "ST-001"), ready("ST-003", "ST-001")], stories: { "ST-001": { ...stored("blocked", "spec"), id: "ST-001" } }, held: new Map(), only: ["ST-003"] });
  assert.deepEqual(only.map((w) => w.id), ["ST-003"]);
  const planned = waitingStories({ entries: [], stories: { "ST-002": { ...stored("planned"), id: "ST-002" } }, held: new Map([["ST-002", "ST-001"]]), only: null });
  assert.deepEqual(planned.map((w) => [w.id, w.why]), [["ST-002", "held: ST-001 proposes a change to it"]]);
  const cycle = waitingStories({ entries: [ready("ST-002", "ST-003"), ready("ST-003", "ST-002")], stories: {}, held: new Map(), only: null });
  assert.deepEqual(cycle, []);
});
