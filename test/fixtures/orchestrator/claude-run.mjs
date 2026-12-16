/**
 * What the flows over the Claude adapter share (`orchestrator-claude-run*.test.mjs`): the result lines of the stand-in program
 * (`./claude`) and a run driven by the real adapter on it. Several files because Node runs the tests of one file one after the
 * other; one that passes 30 seconds is split.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createClaudeAdapter } from "../../../.claude/orchestrator/harness/claude.ts";
import { implemented } from "./fake-harness.mjs";
import { claudeFixture, launch } from "./project.mjs";

const MODEL = "claude-sonnet-5-5";
const USAGE = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 10 };
export const STORY = "docs/stories/ST-001-extract-helper.md";
export const CRITERIA = [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }];

/** The result line of a call: this call cost 0.25, `total` is what the session cost so far (after --resume more than that). */
export const line = (output, { total = 0.25, over = {} } = {}) => ({
  subtype: "success", is_error: false, api_error_status: null, result: JSON.stringify(output), structured_output: output, usage: USAGE,
  total_cost_usd: total,
  model_usage_since_last_result: { [MODEL]: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 10, costUSD: 0.25 } },
  permission_denials: [], ...over,
});
export const built = (over = {}, extra = {}) => ({
  commits: [{ path: "src/helper.ts", content: "export const helper = () => 1;\n", message: "ST-001: extract the helper" }],
  tick: STORY,
  result: line(implemented({ criteria: CRITERIA, ...over })),
  ...extra,
});
export const reply = (output, extra = {}) => ({ result: line(output), ...extra });
export const flag = (argv, name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
export const sessionOf = (call) => flag(call.argv, "--session-id") ?? flag(call.argv, "--resume");

/** Runs the project's run over the Claude adapter, the program being the stand-in with these calls. */
export async function viaClaude(p, calls, options = {}) {
  const dir = join(p.scratch, "fake-claude");
  const saved = { scenario: process.env.FAKE_CLAUDE_SCENARIO, dir: process.env.FAKE_CLAUDE_DIR };
  process.env.FAKE_CLAUDE_SCENARIO = JSON.stringify({ calls });
  process.env.FAKE_CLAUDE_DIR = dir;
  p.config.harness = "claude";
  try {
    const adapter = createClaudeAdapter({ bin: claudeFixture, closeGraceMs: 300 });
    const r = await launch(p, [], { ...options, adapter });
    const log = existsSync(join(dir, "log.jsonl")) ? readFileSync(join(dir, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
    return { ...r, calls: log };
  } finally {
    for (const [key, value] of [["FAKE_CLAUDE_SCENARIO", saved.scenario], ["FAKE_CLAUDE_DIR", saved.dir]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

