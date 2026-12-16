import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFeature } from "../.claude/lib/feature-spec.ts";
import { featureRuleIds, featureSection } from "../.claude/lib/pack.ts";

// The feature around a story: the section of the context pack (`pack.featureSection`, `story-context.ts`) and
// `q feature`. Design: docs/plans/feature-spec.md, task F3. One fixture feature with the three interactions of the plan.

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");

// ---------------------------------------------------------------------------------------------------------------------
// The fixture
// ---------------------------------------------------------------------------------------------------------------------
function install() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-feature-pack-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const result = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  return dir;
}

function write(dir, path, content) {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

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
events:
  - id: EVT-OrderRefunded
    name: Order refunded
    aggregate: AGG-Order
commands:
  - id: CMD-RefundOrder
    name: Refund order
    actor: ACT-Clerk
    aggregate: AGG-Order
    produces: [EVT-OrderRefunded]
policies:
  - id: POL-RestockOnRefund
    name: Restock on refund
    when: [EVT-OrderRefunded]
    then: [CMD-RefundOrder]
hotspots:
  - id: HS-12
    question: Does a partial refund close the order?
    status: resolved
    resolution: Only a full refund closes it. The long history is in the research file.
  - id: HS-13
    question: Who pays the refund fee?
`;

const SPEC_FILE = "docs/features/order-refunds.md";
const spec = ({ outOfScope = "- Refunds to another payment method than the one used", lines } = {}) => `---
feature: order-refunds
title: Refund an order
---

## Goal

A clerk can refund a paid order in full or in part.
The customer sees the refund in the order history.

## Out of scope

${outOfScope}

## Interactions

${(lines ?? [
  "- ST-041, ST-044 · HS-12 – A partial refund leaves the order open; only a full refund closes it.",
  "- ST-042, ST-043 · temporary – Until ST-043 is done, a refund is recorded but the customer is not told.",
  "- ST-017, ST-044 · POL-RestockOnRefund – A refund of a shipped order must not restock it twice.",
]).join("\n")}
`;

const story = (id, { title, deps = [], feature = "order-refunds", status = "ready", type = "task", body = "" } = {}) => `---
id: ${id}
title: ${title ?? `Task ${id}`}
type: ${type}
priority: should
${feature ? `feature: ${feature}\n` : ""}depends_on: [${deps.join(", ")}]
status: ${status}
---

## Task
Do ${id}. ${body}

## Acceptance Criteria
- [ ] Done
`;

const closingStory = (id = "ST-045", { deps = [], status = "review" } = {}) => `---
id: ${id}
title: The refund feature works as a whole
type: feature-check
feature: order-refunds
priority: must
risk: medium
depends_on: [${deps.join(", ")}]
status: ${status}
---

## Task
Check the whole feature.

## Acceptance Criteria

Scenario: A partly refunded order can be refunded in full later
  Given a partly refunded order
  When the clerk refunds the rest
  Then the order is closed

## Out of Scope
- none

## Open Questions
- none
`;

const STORIES = {
  "ST-041": story("ST-041", { title: "Refund an order in part" }),
  "ST-042": story("ST-042", { title: "Record a refund" }),
  "ST-043": story("ST-043", { title: "Tell the customer", deps: ["ST-042"] }),
  "ST-044": story("ST-044", { title: "Close a fully refunded order", deps: ["ST-041"] }),
  "ST-017": story("ST-017", { title: "Ship an order", feature: "shipping", status: "done" }),
  "ST-045": closingStory(),
};

const file = (id) => `docs/stories/${id}-story.md`;

let proto;
const project = ({ specText = spec(), stories = STORIES, extra = {} } = {}) => {
  proto ??= install();
  const dir = mkdtempSync(join(tmpdir(), "kataster-feature-pack-run-"));
  cpSync(proto, dir, { recursive: true });
  write(dir, "docs/domain/events.yaml", MODEL);
  if (specText !== null) write(dir, SPEC_FILE, specText);
  for (const [id, text] of Object.entries({ ...stories, ...extra })) write(dir, file(id), text);
  return dir;
};

const script = (dir, path, args) => {
  const r = spawnSync(process.execPath, [join(dir, ".claude", path), ...args], { cwd: dir, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const pack = (dir, id) => {
  const r = script(dir, "skills/implement/scripts/story-context.ts", [id]);
  assert.equal(r.code, 0, `${r.out}${r.err}`);
  return r.out;
};
const q = (dir, ...args) => script(dir, "skills/domain-model/scripts/q.ts", args);

const section = (out, heading) => {
  const start = out.indexOf(`## ${heading}`);
  assert.notEqual(start, -1, `no section '${heading}' in the pack:\n${out}`);
  const next = out.indexOf("\n## ", start + 1);
  return out.slice(start, next === -1 ? undefined : next);
};
const FEATURE = "Feature `order-refunds`";
const featureOf = (out) => section(out, FEATURE).trimEnd();

// ---------------------------------------------------------------------------------------------------------------------
// The pack, per role
// ---------------------------------------------------------------------------------------------------------------------
test("an earlier story: goal, limit, the stories, and the interaction another story builds", () => {
  const dir = project();
  const out = pack(dir, "ST-041");
  const f = featureOf(out);
  assert.match(f, /^## Feature `order-refunds` \(`docs\/features\/order-refunds\.md`\)\n\nA clerk can refund a paid order in full or in part\.\nThe customer sees the refund in the order history\.\n\n/);
  assert.match(f, /\*\*Out of scope of the feature:\*\*\n\n- Refunds to another payment method than the one used\n\n### Stories of the feature\n\n/);
  assert.match(
    f,
    /### Stories of the feature\n\n- ST-041 – Refund an order in part – \*\*this story\*\*\n- ST-042 – Record a refund – \*\*ready\*\*\n- ST-043 – Tell the customer – \*\*ready\*\*\n- ST-044 – Close a fully refunded order – \*\*ready\*\*\n- ST-045 – The refund feature works as a whole – \*\*review\*\*\n/,
  );
  assert.doesNotMatch(f, /ST-017 – Ship an order/, "a story of another feature is not a story of this one");
  assert.match(f, /### Interactions of this story\n\n- \*\*Not here – ST-044 builds it\.\*\* With ST-044 · HS-12 – A partial refund leaves the order open; only a full refund closes it\.\n\n/);
  assert.match(f, /An interaction another story builds is not missing here: do not build it, and do not report it as a finding\. A merge blocker is reported in any case\.$/);
  // Nothing about an interaction that does not name the story.
  assert.doesNotMatch(f, /ST-042, ST-043|ST-043 is done|restock/i);
  assert.equal((f.match(/^- \*\*/gm) ?? []).length, 1);
  // The section stands right after Dependencies (here: none) and before the model; the other story's rules stay out of it.
  assert.ok(out.indexOf("## Feature") < out.indexOf("## Event storming model"));
  const model = out.slice(out.indexOf("## Event storming model"));
  assert.doesNotMatch(model, /HS-12|POL-RestockOnRefund|Resolved hotspots/, "an interaction another story builds adds no rule ID");
});

test("the building story: it says so, and the rule IDs of its interactions join the model", () => {
  const dir = project();
  const out = pack(dir, "ST-044");
  const f = featureOf(out);
  assert.match(f, /- \*\*This story builds and tests it\.\*\* With ST-041 · HS-12 – A partial refund leaves the order open; only a full refund closes it\.\n/);
  assert.match(f, /- \*\*This story builds and tests it\.\*\* With ST-017 · POL-RestockOnRefund – A refund of a shipped order must not restock it twice\.\n/);
  assert.doesNotMatch(f.slice(f.indexOf("### Interactions")), /ST-042|temporary/, "the interaction of ST-042 and ST-043 does not name this story");
  // The story's own text names neither rule: both come from the interactions it builds.
  assert.doesNotMatch(readFileSync(join(dir, file("ST-044")), "utf8"), /HS-12|POL-/);
  assert.match(out, /POL-RestockOnRefund/);
  assert.match(out, /### Resolved hotspots \(decisions\)\n\n- HS-12 – Only a full refund closes it\n/);
  assert.ok(out.indexOf("## Dependencies") < out.indexOf("## Feature"), "Dependencies first, then the feature");
  assert.match(section(out, "Dependencies"), /- ST-041 – Refund an order in part – \*\*ready\*\*/);
});

test("temporary: the earlier story leaves it, the later one ends it; the bold part is the only change", () => {
  const dir = project();
  const early = featureOf(pack(dir, "ST-042"));
  assert.match(early, /- \*\*Temporary until ST-043 – leave it\.\*\* With ST-043 · temporary – Until ST-043 is done, a refund is recorded but the customer is not told\.\n/);
  const late = pack(dir, "ST-043");
  assert.match(featureOf(late), /- \*\*This story ends this state\.\*\* With ST-042 · temporary – Until ST-043 is done, a refund is recorded but the customer is not told\.\n/);
  assert.doesNotMatch(late, /POL-RestockOnRefund|HS-12/, "temporary has no rule ID to add");
});

test("the closing story: every interaction, its own closing paragraph, only outside dependencies", () => {
  const dir = project({ extra: { "ST-045": closingStory("ST-045", { deps: ["ST-017"] }) } });
  const out = pack(dir, "ST-045");
  const f = featureOf(out);
  assert.match(f, /### Interactions of the feature\n\n- ST-041, ST-044 · HS-12 – A partial refund/);
  assert.match(f, /\n- ST-042, ST-043 · temporary – Until ST-043 is done/);
  assert.match(f, /\n- ST-017, ST-044 · POL-RestockOnRefund – A refund of a shipped order/);
  assert.match(f, /This story checks the finished feature\. Write the scenarios as tests against what is there\. Where one is red, fix the code as far as the documented rules say what is right; where they do not, the story is blocked\.$/);
  assert.doesNotMatch(f, /is not missing here|\*\*Not here|\*\*This story builds/);
  assert.match(f, /- ST-045 – The refund feature works as a whole – \*\*this story\*\*/);
  // Dependencies: the written one outside the feature stays, the stories the list already shows are gone.
  assert.equal(section(out, "Dependencies"), "## Dependencies\n\n- ST-017 – Ship an order – **done**\n");
  assert.match(out, /HS-12 – Only a full refund closes it/);
  assert.match(out, /POL-RestockOnRefund/);
});

test("the closing story with nothing outside the feature has no Dependencies heading", () => {
  const dir = project();
  const out = pack(dir, "ST-045");
  assert.doesNotMatch(out, /## Dependencies/);
  assert.match(featureOf(out), /- ST-041 – Refund an order in part – \*\*ready\*\*/);
});

test("an interaction without an order says so, and its rule joins the model", () => {
  const lines = ["- ST-041, ST-042 · HS-13 – Who pays the refund fee is open for both."];
  const dir = project({ specText: spec({ lines }) });
  const out = pack(dir, "ST-041");
  assert.match(featureOf(out), /- \*\*Order not settled\.\*\* With ST-042 · HS-13 – Who pays the refund fee is open for both\.\n/);
  assert.match(out, /Who pays the refund fee\?/, "the open hotspot, in full");
});

test("out of scope is a list under its label; '- none' leaves out both", () => {
  const dir = project({ specText: spec({ outOfScope: "- none" }) });
  const f = featureOf(pack(dir, "ST-041"));
  assert.doesNotMatch(f, /Out of scope/);
  assert.match(f, /in part\.\nThe customer sees the refund in the order history\.\n\n### Stories of the feature/);
  const two = project({ specText: spec({ outOfScope: "- Refunds to another method\n- Refunds of gift cards" }) });
  assert.match(featureOf(pack(two, "ST-041")), /\*\*Out of scope of the feature:\*\*\n\n- Refunds to another method\n- Refunds of gift cards\n\n### Stories/);
});

test("a story without an interaction has no Interactions heading and no closing paragraph", () => {
  const dir = project({ specText: spec({ lines: ["- ST-041, ST-044 · HS-12 – Only these two."] }) });
  const f = featureOf(pack(dir, "ST-042"));
  assert.match(f, /### Stories of the feature/);
  assert.doesNotMatch(f, /Interactions|is not missing here/);
  assert.match(f.trimEnd(), /- ST-045 – The refund feature works as a whole – \*\*review\*\*$/, "the list of stories is the end");
  const none = project({ specText: spec({ lines: ["- none"] }) });
  assert.doesNotMatch(featureOf(pack(none, "ST-041")), /Interactions/);
});

test("an empty goal or an empty out of scope leaves out its text, its label and its blank lines", () => {
  const empty = (goal, limit) =>
    `---\nfeature: order-refunds\ntitle: Refund an order\n---\n\n## Goal\n\n${goal}\n\n## Out of scope\n\n${limit}\n\n## Interactions\n\n- none\n`;
  const heading = "## Feature `order-refunds` (`docs/features/order-refunds.md`)\n\n### Stories of the feature\n\n";
  // Both empty: the heading is followed by the list of stories, nothing between.
  const both = featureOf(pack(project({ specText: empty("", "") }), "ST-041"));
  assert.ok(both.startsWith(heading), `nothing between the heading and the stories:\n${both}`);
  assert.doesNotMatch(both, /Out of scope|\n\n\n/);
  // Only the goal is empty: the limit stays, under its label, without a leading blank pair.
  const noGoal = featureOf(pack(project({ specText: empty("", "- Gift cards") }), "ST-041"));
  assert.match(noGoal, /^## Feature `order-refunds` \(`docs\/features\/order-refunds\.md`\)\n\n\*\*Out of scope of the feature:\*\*\n\n- Gift cards\n\n### Stories of the feature/);
  // Only the limit is empty: the goal stays and no label follows it.
  const noLimit = featureOf(pack(project({ specText: empty("A clerk can refund.", "") }), "ST-041"));
  assert.match(noLimit, /^## Feature `order-refunds` \(`docs\/features\/order-refunds\.md`\)\n\nA clerk can refund\.\n\n### Stories of the feature/);
  assert.doesNotMatch(noLimit, /Out of scope/);
});

test("no spec: the heading without the path, and the list of stories only", () => {
  const dir = project({ specText: null });
  const f = featureOf(pack(dir, "ST-041"));
  assert.match(f, /^## Feature `order-refunds`\n\n### Stories of the feature\n\n- ST-041 – Refund an order in part – \*\*this story\*\*\n/);
  assert.doesNotMatch(f, /docs\/features|Interactions|Out of scope/);
});

test("a spec that cannot be parsed: one line in place of the texts; the pack still works", () => {
  const dir = project({ specText: "No frontmatter here.\n\n## Goal\n\nSomething.\n" });
  const f = featureOf(pack(dir, "ST-041"));
  assert.match(f, /^## Feature `order-refunds` \(`docs\/features\/order-refunds\.md`\)\n\n`docs\/features\/order-refunds\.md` cannot be read – run the spec linter\n\n### Stories of the feature/);
  assert.doesNotMatch(f, /Something\.|Interactions/);
  assert.match(pack(dir, "ST-045"), /cannot be read – run the spec linter/);
});

test("a spec with a broken interaction line: the texts, the line that is left, and a note that one may be missing", () => {
  const lines = [
    "- ST-041, ST-044 · HS-12 – A partial refund leaves the order open.",
    "- ST-042 ST-043 temporary Until ST-043 is done.",
  ];
  const dir = project({ specText: spec({ lines }) });
  const f = featureOf(pack(dir, "ST-041"));
  assert.match(f, /A clerk can refund a paid order/);
  assert.match(f, /\*\*Not here – ST-044 builds it\.\*\* With ST-044 · HS-12 – A partial refund leaves the order open\./);
  assert.match(f, /\n`docs\/features\/order-refunds\.md` has errors – an interaction may be missing here; run the spec linter\n/);
  assert.doesNotMatch(f, /cannot be read/);
});

test("a closed feature shows what the file says, errors included", () => {
  const closed = { ...STORIES, "ST-041": story("ST-041", { status: "done" }), "ST-044": story("ST-044", { status: "done", deps: ["ST-041"] }), "ST-045": closingStory("ST-045", { status: "done" }) };
  const dir = project({ stories: closed, specText: spec({ lines: ["- ST-041, ST-044 · HS-12 – Fine.", "- broken"] }) });
  assert.match(featureOf(pack(dir, "ST-042")), /has errors – an interaction may be missing here/);
});

test("no section for a story of a feature of its own; superseded stories do not make a feature", () => {
  const alone = project({ extra: { "ST-050": story("ST-050", { feature: "solo" }) } });
  assert.doesNotMatch(pack(alone, "ST-050"), /## Feature/);
  const dropped = project({
    stories: { "ST-050": story("ST-050", { feature: "solo" }), "ST-051": story("ST-051", { feature: "solo", status: "superseded" }) },
    specText: null,
  });
  assert.doesNotMatch(pack(dropped, "ST-050"), /## Feature/, "at least one other story that is not superseded");
  const one = project({ stories: { "ST-050": story("ST-050", { feature: "solo" }), "ST-052": story("ST-052", { feature: "solo", status: "draft" }) }, specText: null });
  const f = section(pack(one, "ST-050"), "Feature `solo`");
  assert.match(f, /- ST-052 – Task ST-052 – \*\*draft\*\*/, "a feature with no dependency between its stories gets the section too");
  assert.doesNotMatch(f, /ST-051/);
});

test("a story without a feature has the same pack as before, byte for byte", () => {
  const free = story("ST-060", { feature: null, body: "AGG-Order is meant." });
  const without = project({ specText: null, extra: { "ST-060": free } });
  const withSpec = project({ extra: { "ST-060": free } });
  const a = pack(without, "ST-060");
  assert.equal(pack(withSpec, "ST-060"), a, "a spec of another feature changes nothing");
  assert.doesNotMatch(a, /## Feature/);
  // The same for a story of a feature whose file is broken.
  writeFileSync(join(withSpec, SPEC_FILE), "garbage", "utf8");
  assert.equal(pack(withSpec, "ST-060"), a);
});

// ---------------------------------------------------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------------------------------------------------
test("featureSection: an interaction with no story left to order says 'Order not settled' (ok: false, no pairs)", () => {
  const stories = new Map(
    ["ST-041", "ST-042"].map((id) => [id, { id, feature: "f", type: "task", status: id === "ST-041" ? "superseded" : "ready", deps: [], text: "" }]),
  );
  const titles = new Map([["ST-041", "One"], ["ST-042", "Two"]]);
  const { spec: s } = parseFeature("f", "---\nfeature: f\ntitle: F\n---\n\n## Goal\n\nG.\n\n## Out of scope\n\n- none\n\n## Interactions\n\n- ST-041, ST-099 · HS-13 – A story that does not exist.\n");
  const input = { slug: "f", id: "ST-041", stories, titles, file: { path: "docs/features/f.md", spec: s, errors: [] } };
  assert.match(featureSection(input).join("\n"), /- \*\*Order not settled\.\*\* With ST-099 · HS-13 – A story that does not exist\./);
  assert.deepEqual(featureRuleIds(input), ["HS-13"]);
  assert.deepEqual(featureRuleIds({ ...input, file: null }), []);
  assert.deepEqual(featureSection({ ...input, slug: "other", stories }), [], "no other story of the feature");
});

// ---------------------------------------------------------------------------------------------------------------------
// q feature
// ---------------------------------------------------------------------------------------------------------------------
test("q feature: goal, limit, interactions with their building story, stories, the closing story, open or closed", () => {
  const dir = project();
  const r = q(dir, "feature", "order-refunds");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^# Feature `order-refunds` – Refund an order\n\nSpec: `docs\/features\/order-refunds\.md`\. Open\./);
  assert.match(r.out, /## Goal\n\nA clerk can refund a paid order in full or in part\./);
  assert.match(r.out, /## Out of scope\n\n- Refunds to another payment method than the one used/);
  assert.match(r.out, /- ST-041, ST-044 · HS-12 – A partial refund leaves the order open; only a full refund closes it\.\n  Built and tested by ST-044\./);
  assert.match(r.out, /- ST-042, ST-043 · temporary – Until ST-043 is done[^\n]*\n  Temporary until ST-043 is done\./);
  assert.match(r.out, /- ST-017, ST-044 · POL-RestockOnRefund – [^\n]*\n  Built and tested by ST-044\./);
  assert.match(r.out, /## Stories\n\nST-041 · ready · task · Refund an order in part\nST-042 /);
  assert.match(r.out, /ST-045 · review · feature-check · The refund feature works as a whole/);
  assert.match(r.out, /Closing story: ST-045 \(review\)\.\s*$/);
  const data = JSON.parse(q(dir, "feature", "order-refunds", "--json").out);
  assert.equal(data.closed, false);
  assert.deepEqual(data.closingStories, ["ST-045"]);
  assert.equal(data.interactions[0].building, "ST-044");
  assert.deepEqual(data.interactions[0].stories, ["ST-041", "ST-044"]);
  assert.equal(data.goal.split("\n")[0], "A clerk can refund a paid order in full or in part.");
  assert.ok(data.stories.every((s) => Array.isArray(s.deps)), "a story row carries its dependencies");
});

test("q feature: done and superseded stories are listed; a done closing story means closed", () => {
  const stories = { ...STORIES, "ST-041": story("ST-041", { status: "done" }), "ST-046": story("ST-046", { status: "superseded" }), "ST-045": closingStory("ST-045", { status: "done" }) };
  const dir = project({ stories });
  const r = q(dir, "feature", "order-refunds");
  assert.match(r.out, /\*\*Closed\*\* – the closing story is done\./);
  assert.match(r.out, /ST-041 · done · task/);
  assert.match(r.out, /ST-046 · superseded · task/);
  assert.equal(JSON.parse(q(dir, "feature", "order-refunds", "--json").out).closed, true);
});

test("q feature: a superseded closing story is no closing story; only the open one is named", () => {
  const stories = { ...STORIES, "ST-046": closingStory("ST-046", { status: "superseded" }) };
  const dir = project({ stories });
  const r = q(dir, "feature", "order-refunds");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /ST-046 · superseded · feature-check/, "the superseded one is still a story of the feature");
  assert.match(r.out, /Closing story: ST-045 \(review\)\.\s*$/);
  assert.doesNotMatch(r.out, /Closing story:[^\n]*ST-046/);
  const data = JSON.parse(q(dir, "feature", "order-refunds", "--json").out);
  assert.deepEqual(data.closingStories, ["ST-045"]);
  assert.equal(data.closed, false);
});

test("q feature: a feature that only stories name is answered without the texts", () => {
  const dir = project({ specText: null });
  const r = q(dir, "feature", "order-refunds");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /No spec file \(`docs\/features\/order-refunds\.md`\)\. Open\./);
  assert.doesNotMatch(r.out, /## Goal|## Interactions/);
  assert.match(r.out, /## Stories\n\nST-041 /);
  assert.equal(JSON.parse(q(dir, "feature", "order-refunds", "--json").out).goal, null);
});

test("q feature: a spec that cannot be read says so and lists the errors; one with errors says an interaction may be missing", () => {
  const broken = project({ specText: "garbage\n" });
  const r = q(broken, "feature", "order-refunds");
  assert.equal(r.code, 0);
  assert.match(r.out, /`docs\/features\/order-refunds\.md` cannot be read – run the spec linter\n\n- frontmatter is missing/);
  assert.match(r.out, /## Stories/);
  const partly = project({ specText: spec({ lines: ["- ST-041, ST-044 · HS-12 – Fine.", "- broken"] }) });
  const p = q(partly, "feature", "order-refunds");
  assert.match(p.out, /has errors – an interaction may be missing here; run the spec linter/);
  assert.match(p.out, /ST-041, ST-044 · HS-12 – Fine\./);
});

test("q feature: an unknown slug is exit 2 with the three nearest, from specs and from stories", () => {
  const dir = project({ extra: { "ST-050": story("ST-050", { feature: "order-returns" }), "ST-051": story("ST-051", { feature: "shipping-labels" }) } });
  write(dir, "docs/features/order-refund-fees.md", spec().replace("feature: order-refunds", "feature: order-refund-fees"));
  const r = q(dir, "feature", "order-refund");
  assert.equal(r.code, 2);
  assert.match(r.err, /^Unknown feature 'order-refund'\. Nearest: [^;]+; [^;]+; [^;]+\.\n?$/);
  for (const near of ["order-refunds", "order-refund-fees", "order-returns"]) assert.ok(r.err.includes(near), `${near} in: ${r.err}`);
  assert.equal(q(dir, "feature").code, 2, "a slug is needed");
});

test("q feature-pack --feature: the same answer; an unknown feature stays exit 0 with 'No story matches.'", () => {
  const dir = project();
  const known = q(dir, "feature-pack", "--feature", "order-refunds");
  assert.equal(known.code, 0, known.err);
  assert.match(known.out, /## Feature `order-refunds` – Refund an order\n/);
  assert.match(known.out, /### Goal\n\nA clerk can refund/);
  assert.match(known.out, /### Interactions\n\n- ST-041, ST-044 · HS-12/);
  assert.doesNotMatch(known.out, /## Stories of feature/);
  assert.equal(JSON.parse(q(dir, "feature-pack", "--feature", "order-refunds", "--json").out).feature.slug, "order-refunds");
  const fresh = q(dir, "feature-pack", "--feature", "something-new");
  assert.equal(fresh.code, 0, fresh.err);
  assert.match(fresh.out, /## Feature `something-new`\n\nNo story matches\./);
});

// ---------------------------------------------------------------------------------------------------------------------
// Read-only
// ---------------------------------------------------------------------------------------------------------------------
test("q feature changes no file", () => {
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
  for (const args of [["feature", "order-refunds"], ["feature", "order-refunds", "--json"], ["feature-pack", "--feature", "order-refunds"], ["feature", "nope"]]) q(dir, ...args);
  assert.equal(snapshot(), before);
});

test.after(() => {
  if (proto) rmSync(proto, { recursive: true, force: true });
});
