import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_OUTSIDE, candidates, pairLine } from "../.claude/lib/interactions.ts";

// `interactions.ts`: candidates for the interactions of a feature, from the model only. Design: docs/plans/feature-spec.md,
// task F4. The rules are pure (`lib/interactions.ts`) and tested as tables; the script is run in an installed project.

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");

// ---------------------------------------------------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------------------------------------------------
const story = (id, o = {}) => ({ id, feature: "f", type: "domain", status: "ready", aggregate: null, command: null, events: [], ...o });
const model = ({ policies = [], readModels = [], produces = [] } = {}) => ({ policies, readModels, produces: new Map(produces) });
const lines = (c) => c.pairs.map(pairLine);

test("policy: an event of one story in `when`, the command of the other in `then` – in both directions", () => {
  const m = model({ policies: [{ id: "POL-Restock", when: ["EVT-A"], then: ["CMD-B"] }] });
  const a = story("ST-001", { command: "CMD-A", events: ["EVT-A"] });
  const b = story("ST-002", { command: "CMD-B", events: ["EVT-B"] });
  assert.deepEqual(lines(candidates("f", [a, b], m, new Set())), ["ST-001 + ST-002 – policy POL-Restock"]);
  // The story that holds the command has the lower ID: the pair is the same.
  const swapped = [story("ST-001", { command: "CMD-B" }), story("ST-002", { command: "CMD-A", events: ["EVT-A"] })];
  assert.deepEqual(lines(candidates("f", swapped, m, new Set())), ["ST-001 + ST-002 – policy POL-Restock"]);
  // The event only on the wrong side of the policy: no pair.
  const none = [story("ST-001", { command: "CMD-B", events: ["EVT-B"] }), story("ST-002", { command: "CMD-A", events: ["EVT-X"] })];
  assert.deepEqual(lines(candidates("f", none, m, new Set())), []);
});

test("read model: an event of each story is in `fed_by` of the same read model", () => {
  const m = model({ readModels: [{ id: "RM-History", fedBy: ["EVT-A", "EVT-B"] }] });
  const stories = [story("ST-001", { events: ["EVT-A"] }), story("ST-002", { events: ["EVT-B"] }), story("ST-003", { events: ["EVT-X"] })];
  assert.deepEqual(lines(candidates("f", stories, m, new Set())), ["ST-001 + ST-002 – read model RM-History"]);
  // Two events of the same story are no interaction.
  assert.deepEqual(lines(candidates("f", [story("ST-001", { events: ["EVT-A", "EVT-B"] })], m, new Set())), []);
});

test("a story that names only its command has the events the command produces", () => {
  const m = model({ readModels: [{ id: "RM-History", fedBy: ["EVT-A", "EVT-B"] }], produces: [["CMD-A", ["EVT-A"]]] });
  const stories = [story("ST-001", { command: "CMD-A" }), story("ST-002", { events: ["EVT-B"] })];
  assert.deepEqual(lines(candidates("f", stories, m, new Set())), ["ST-001 + ST-002 – read model RM-History"]);
});

test("aggregate: both name the same one; every reason of a pair is on its line, the strongest first", () => {
  const m = model({ policies: [{ id: "POL-Restock", when: ["EVT-A"], then: ["CMD-B"] }] });
  const stories = [
    story("ST-041", { aggregate: "AGG-Order", command: "CMD-A", events: ["EVT-A"] }),
    story("ST-044", { aggregate: "AGG-Order", command: "CMD-B" }),
    story("ST-045", { aggregate: "AGG-Order", command: "CMD-C" }),
  ];
  assert.deepEqual(lines(candidates("f", stories, m, new Set())), [
    "ST-041 + ST-044 – policy POL-Restock; aggregate AGG-Order",
    "ST-041 + ST-045 – aggregate AGG-Order",
    "ST-044 + ST-045 – aggregate AGG-Order",
  ]);
});

test("superseded and done stories of the feature, and the closing story, take no part; the pair is listed once", () => {
  const m = model();
  const stories = [
    story("ST-001", { aggregate: "AGG-Order" }),
    story("ST-002", { aggregate: "AGG-Order" }),
    story("ST-003", { aggregate: "AGG-Order", status: "superseded" }),
    story("ST-004", { aggregate: "AGG-Order", status: "done" }),
    story("ST-005", { aggregate: "AGG-Order", type: "feature-check" }),
  ];
  assert.deepEqual(lines(candidates("f", stories, m, new Set())), ["ST-001 + ST-002 – aggregate AGG-Order"]);
  // A superseded story outside the feature is no partner either.
  const outside = [story("ST-001", { aggregate: "AGG-Order" }), story("ST-090", { feature: "g", status: "superseded", aggregate: "AGG-Order" })];
  assert.deepEqual(lines(candidates("f", outside, m, new Set())), []);
});

test("outside: only `done` stories of other features or of none, with the higher ID first", () => {
  const m = model();
  const stories = [
    story("ST-001", { aggregate: "AGG-Order" }),
    story("ST-017", { feature: "g", status: "done", aggregate: "AGG-Order" }),
    story("ST-018", { feature: null, status: "done", aggregate: "AGG-Order" }),
    story("ST-019", { feature: "g", status: "ready", aggregate: "AGG-Order" }),
  ];
  const c = candidates("f", stories, m, new Set());
  assert.deepEqual(lines(c), ["ST-001 + ST-018 – aggregate AGG-Order", "ST-001 + ST-017 – aggregate AGG-Order"]);
  assert.ok(c.pairs.every((p) => p.outside));
});

test("pairs inside the feature come first, then the outside ones", () => {
  const m = model();
  const stories = [
    story("ST-010", { aggregate: "AGG-Order" }),
    story("ST-020", { aggregate: "AGG-Order" }),
    story("ST-001", { feature: "g", status: "done", aggregate: "AGG-Order" }),
  ];
  assert.deepEqual(lines(candidates("f", stories, m, new Set())), [
    "ST-010 + ST-020 – aggregate AGG-Order",
    "ST-001 + ST-010 – aggregate AGG-Order",
    "ST-001 + ST-020 – aggregate AGG-Order",
  ]);
});

test("30 done stories on one aggregate: 10 are named, the rest is counted", () => {
  const m = model();
  const done = Array.from({ length: 30 }, (_, i) => story(`ST-${String(100 + i)}`, { feature: "g", status: "done", aggregate: "AGG-Order" }));
  const c = candidates("f", [story("ST-001", { aggregate: "AGG-Order" }), ...done], m, new Set());
  assert.equal(c.pairs.length, MAX_OUTSIDE);
  assert.deepEqual(c.pairs.map((p) => p.stories[1]), done.slice(20).reverse().map((s) => s.id), "the ten with the higher IDs");
  assert.deepEqual(c.left, [{ story: "ST-001", reason: { kind: "aggregate", id: "AGG-Order" }, count: 20 }]);
});

test("of the outside stories a policy comes before a read model before an aggregate, whatever the ID", () => {
  const m = model({
    policies: [{ id: "POL-X", when: ["EVT-A"], then: ["CMD-P"] }],
    readModels: [{ id: "RM-X", fedBy: ["EVT-A", "EVT-R"] }],
  });
  const own = story("ST-001", { aggregate: "AGG-Order", command: "CMD-A", events: ["EVT-A"] });
  const outside = [
    story("ST-900", { feature: "g", status: "done", aggregate: "AGG-Order" }),
    story("ST-100", { feature: "g", status: "done", events: ["EVT-R"] }),
    story("ST-050", { feature: "g", status: "done", command: "CMD-P" }),
  ];
  assert.deepEqual(lines(candidates("f", [own, ...outside], m, new Set())), [
    "ST-001 + ST-050 – policy POL-X",
    "ST-001 + ST-100 – read model RM-X",
    "ST-001 + ST-900 – aggregate AGG-Order",
  ]);
});

test("what is left out is counted under its strongest reason", () => {
  const m = model({ policies: [{ id: "POL-X", when: ["EVT-A"], then: ["CMD-P"] }] });
  const own = story("ST-001", { aggregate: "AGG-Order", events: ["EVT-A"] });
  const policy = Array.from({ length: 11 }, (_, i) => story(`ST-2${String(i).padStart(2, "0")}`, { feature: "g", status: "done", command: "CMD-P" }));
  const aggregate = Array.from({ length: 3 }, (_, i) => story(`ST-3${i}0`, { feature: "g", status: "done", aggregate: "AGG-Order" }));
  const c = candidates("f", [own, ...policy, ...aggregate], m, new Set());
  assert.equal(c.pairs.length, 10);
  assert.deepEqual(c.left, [{ story: "ST-001", reason: { kind: "policy", id: "POL-X" }, count: 1 }, { story: "ST-001", reason: { kind: "aggregate", id: "AGG-Order" }, count: 3 }]);
});

test("a pair that a spec interaction holds is marked noted", () => {
  const stories = [story("ST-041", { aggregate: "AGG-Order" }), story("ST-044", { aggregate: "AGG-Order" })];
  assert.deepEqual(lines(candidates("f", stories, model(), new Set(["ST-041|ST-044"]))), ["ST-041 + ST-044 – aggregate AGG-Order (noted)"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// The script, in an installed project
// ---------------------------------------------------------------------------------------------------------------------
const MODEL = `version: 1
domain: demo
actors:
  - id: ACT-Clerk
    name: Clerk
bounded_contexts:
  - id: BC-Order
    name: Order
    purpose: Orders.
aggregates:
  - id: AGG-Order
    name: Order
    context: BC-Order
  - id: AGG-Stock
    name: Stock
    context: BC-Order
events:
  - id: EVT-OrderRefunded
    name: Order refunded
    aggregate: AGG-Order
  - id: EVT-StockRestocked
    name: Stock restocked
    aggregate: AGG-Stock
  - id: EVT-OrderClosed
    name: Order closed
    aggregate: AGG-Order
commands:
  - id: CMD-RefundOrder
    name: Refund order
    actor: ACT-Clerk
    aggregate: AGG-Order
    produces: [EVT-OrderRefunded]
  - id: CMD-RestockItem
    name: Restock item
    actor: ACT-Clerk
    aggregate: AGG-Stock
    produces: [EVT-StockRestocked]
  - id: CMD-CloseOrder
    name: Close order
    actor: ACT-Clerk
    aggregate: AGG-Order
    produces: [EVT-OrderClosed]
policies:
  - id: POL-RestockOnRefund
    name: Restock on refund
    when: [EVT-OrderRefunded]
    then: [CMD-RestockItem]
read_models:
  - id: RM-OrderHistory
    name: Order history
    fed_by: [EVT-OrderRefunded, EVT-OrderClosed]
`;

const SPEC = `---
feature: order-refunds
title: Refund an order
---

## Goal

A clerk can refund an order.

## Out of scope

- none

## Interactions

- ST-041, ST-042 · POL-RestockOnRefund – A refund restocks once.
`;

const domainStory = (id, { feature = "order-refunds", status = "ready", aggregate, command, events, type = "domain" }) => `---
id: ${id}
title: Story ${id}
type: ${type}
priority: should
${feature ? `feature: ${feature}\n` : ""}${aggregate ? `aggregate: ${aggregate}\n` : ""}${command ? `command: ${command}\n` : ""}${events ? `events: [${events.join(", ")}]\n` : ""}depends_on: []
status: ${status}
---

## Task
Do ${id}.
`;

const STORIES = {
  "ST-041": domainStory("ST-041", { aggregate: "AGG-Order", command: "CMD-RefundOrder", events: ["EVT-OrderRefunded"] }),
  "ST-042": domainStory("ST-042", { aggregate: "AGG-Stock", command: "CMD-RestockItem", events: ["EVT-StockRestocked"] }),
  "ST-043": domainStory("ST-043", { aggregate: "AGG-Order", command: "CMD-CloseOrder", events: ["EVT-OrderClosed"] }),
  "ST-044": domainStory("ST-044", { aggregate: "AGG-Order", status: "superseded" }),
  "ST-045": domainStory("ST-045", { type: "feature-check", aggregate: "AGG-Order" }),
  "ST-017": domainStory("ST-017", { feature: "shipping", status: "done", aggregate: "AGG-Order", command: "CMD-CloseOrder", events: ["EVT-OrderClosed"] }),
  "ST-018": domainStory("ST-018", { feature: "shipping", status: "ready", aggregate: "AGG-Order" }),
};

let proto;
const project = ({ stories = STORIES, spec = SPEC, model = MODEL } = {}) => {
  if (!proto) {
    proto = mkdtempSync(join(tmpdir(), "kataster-interactions-"));
    writeFileSync(join(proto, "package.json"), "{}", "utf8");
    const r = spawnSync(process.execPath, [cli, "init", proto, "--yes", "--no-install"], { cwd: proto, encoding: "utf8" });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    mkdirSync(join(proto, ".claude", "node_modules"), { recursive: true });
    cpSync(yamlSource, join(proto, ".claude", "node_modules", "yaml"), { recursive: true });
  }
  const dir = mkdtempSync(join(tmpdir(), "kataster-interactions-run-"));
  cpSync(proto, dir, { recursive: true });
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, "utf8");
  };
  if (model !== null) put("docs/domain/events.yaml", model);
  if (spec !== null) put("docs/features/order-refunds.md", spec);
  for (const [id, text] of Object.entries(stories)) put(`docs/stories/${id}-story.md`, text);
  return dir;
};
const run = (dir, ...args) => {
  const r = spawnSync(process.execPath, [join(dir, ".claude", "skills", "user-stories", "scripts", "interactions.ts"), ...args], { cwd: dir, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test("the script finds the three reasons, marks the noted pair and ends with the limit of the method", () => {
  const dir = project();
  const r = run(dir, "order-refunds");
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.out,
    [
      "ST-041 + ST-042 – policy POL-RestockOnRefund (noted)",
      "ST-041 + ST-043 – read model RM-OrderHistory; aggregate AGG-Order",
      "ST-017 + ST-041 – read model RM-OrderHistory; aggregate AGG-Order",
      "ST-017 + ST-043 – read model RM-OrderHistory; aggregate AGG-Order",
      "Candidates from the model only – an interaction the model does not know is not listed.",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(r.out, /ST-044|ST-045|ST-018/, "superseded, closing and open outside stories are no partners");
});

test("--json holds the same pairs as data", () => {
  const data = JSON.parse(run(project(), "order-refunds", "--json").out);
  assert.equal(data.feature, "order-refunds");
  assert.deepEqual(data.pairs[0], { stories: ["ST-041", "ST-042"], reasons: [{ kind: "policy", id: "POL-RestockOnRefund" }], noted: true, outside: false });
  assert.equal(data.pairs.length, 4);
  assert.deepEqual(data.left, []);
});

test("no pair is exit 0; a feature that only stories name works without a spec; an unknown slug is exit 2", () => {
  const alone = project({ stories: { "ST-041": STORIES["ST-041"] }, spec: null });
  const r = run(alone, "order-refunds");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^No candidate pairs for feature 'order-refunds'\.\nCandidates from the model only/);
  const unknown = run(alone, "something-else");
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /No feature 'something-else'.*Known: order-refunds/);
  assert.equal(run(alone).code, 2);
  assert.equal(run(alone, "../etc").code, 2, "a slug that cannot be a file name is an unknown feature");
});

test("a spec feature without a story and a model that cannot be read are no failure", () => {
  const dir = project({ stories: {}, model: "actors: [unclosed\n  - : :" });
  const r = run(dir, "order-refunds");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^docs\/domain\/events\.yaml cannot be read – no reason can be found\.\nNo candidate pairs/);
});

test("the script changes no file", () => {
  const dir = project();
  const snapshot = () => {
    const out = [];
    const walk = (d) => {
      for (const name of readdirSync(d).sort()) {
        if (name === "node_modules") continue;
        const p = join(d, name);
        const st = statSync(p);
        if (st.isDirectory()) walk(p);
        else out.push(`${p}:${st.size}:${st.mtimeMs}`);
      }
    };
    walk(dir);
    return out.join("\n");
  };
  const before = snapshot();
  run(dir, "order-refunds");
  run(dir, "order-refunds", "--json");
  assert.equal(snapshot(), before);
  const source = readFileSync(join(root, ".claude", "skills", "user-stories", "scripts", "interactions.ts"), "utf8");
  assert.doesNotMatch(source, /writeFileSync|appendFileSync|mkdirSync|rmSync|renameSync|unlinkSync|spawn|execSync/, "the directory is pre-approved: the script must stay read-only");
});

test("no shipped text points into `templates/docs/`: the installer copies it to `docs/`, the path does not exist there", () => {
  const hits = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "state") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md") && readFileSync(p, "utf8").includes("templates/docs/")) hits.push(p);
    }
  };
  for (const dir of [".claude", ".opencode", "templates"]) walk(join(root, dir));
  assert.deepEqual(hits, []);
});
