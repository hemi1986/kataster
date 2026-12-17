import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_ORCHESTRATOR_CONFIG } from "../.claude/orchestrator/config.ts";
import { unpricedWarning } from "../.claude/orchestrator/main.ts";
import { builds, launch, project } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T13b: the cost of a step where the harness names none (OpenCode with a subscription says 0)
// --------------------------------------------------------------------------
const prices = { "acme/model-x": { input: 1, output: 2 } };
const usage = (costUsd) => ({ input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0, costUsd });
const opencode = (model) => ({ opencode: { model, effort: null }, claude: null });

function priced(limits = {}) {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "other-work", {}]], limits });
  const file = join(p.dir, ".claude", "project.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), metrics: { prices } }));
  p.config.steps.implement = opencode("acme/model-x");
  return p;
}
const costing = (costUsd) => (request) => ({ ...builds()(request), usage: usage(costUsd) });

for (const costUsd of [0, null]) {
  test(`a cost of ${costUsd} with tokens is computed from the price, and the budget counts it`, async () => {
    const r = await launch(priced({ budgetUsd: 1 }), [costing(costUsd)]);
    assert.equal(r.state.stories["ST-001"].steps[0].usage.costUsd, 3);
    assert.equal(r.state.stories["ST-002"], undefined);
    assert.equal(r.result.stop.reason, "budget");
  });
}

test("without a price the value stays as the harness said it", async () => {
  const p = priced();
  p.config.steps.implement = opencode("acme/unknown");
  const r = await launch(p, [costing(0)], { only: ["ST-001"] });
  assert.equal(r.state.stories["ST-001"].steps[0].usage.costUsd, 0);
});

test("the checks warn about OpenCode steps without a price, only when a budget is set", () => {
  const config = structuredClone(DEFAULT_ORCHESTRATOR_CONFIG);
  config.steps = { implement: opencode("acme/model-x"), "code-reviewer": opencode("acme/unknown"), "acceptance-tester": opencode("anthropic/claude-sonnet-5-5") };
  assert.equal(unpricedWarning(config, null, prices), null);
  assert.match(unpricedWarning(config, 5, prices), /code-reviewer \(acme\/unknown\)/);
  assert.doesNotMatch(unpricedWarning(config, 5, prices), /implement|acceptance-tester/);
  assert.match(unpricedWarning(DEFAULT_ORCHESTRATOR_CONFIG, 5, prices), /implement \(names no model\)/);
  assert.equal(unpricedWarning({ ...config, harness: "claude" }, 5, prices), null);
});
