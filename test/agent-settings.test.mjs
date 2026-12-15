import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { agentSettingProblems, applyAgentSettings, frontmatterValue, validSettings } from "../src/agent-settings.mjs";
import { shippedAgents } from "../src/install.mjs";
import { sha } from "../src/util.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = join(root, "bin", "kataster.mjs");

const run = (args) => {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const project = () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-agents-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  return dir;
};
const profileOf = (dir) => JSON.parse(readFileSync(join(dir, ".claude/project.json"), "utf8"));
const setAgents = (dir, agents) => {
  const profile = profileOf(dir);
  if (agents === undefined) delete profile.agents;
  else profile.agents = agents;
  writeFileSync(join(dir, ".claude/project.json"), JSON.stringify(profile, null, 2), "utf8");
};
const agentFile = (dir, name) => readFileSync(join(dir, `.claude/agents/${name}.md`), "utf8");

// What each shipped Claude Code agent runs on, whatever model and effort the session was started with. README has
// the same table with the reason per agent – change both.
const SHIPPED = {
  "story-worker": ["sonnet", "high"],
  "story-builder": ["sonnet", "high"],
  "code-reviewer": ["opus", "high"],
  "acceptance-tester": ["sonnet", "high"],
  "domain-architect": ["opus", "high"],
  "repo-analyst": ["opus", "high"],
  "slice-drafter": ["opus", "high"],
  researcher: ["sonnet", "medium"],
  "ux-designer": ["sonnet", "medium"],
};

test("every shipped Claude Code agent pins model and effort; none inherits the session's model", () => {
  assert.deepEqual(shippedAgents(), Object.keys(SHIPPED).sort());
  for (const [name, [model, effort]] of Object.entries(SHIPPED)) {
    const text = readFileSync(join(root, ".claude/agents", `${name}.md`), "utf8");
    assert.equal(frontmatterValue(text, "model"), model, `${name} model`);
    assert.equal(frontmatterValue(text, "effort"), effort, `${name} effort`);
  }
});

test("no shipped agent uses max, and xhigh only where it was asked for", () => {
  for (const name of shippedAgents()) {
    const effort = frontmatterValue(readFileSync(join(root, ".claude/agents", `${name}.md`), "utf8"), "effort");
    assert.ok(["low", "medium", "high"].includes(effort), `${name}: ${effort}`);
  }
});

test("OpenCode agents carry no model: a fixed one needs a provider prefix, so the project chooses it", () => {
  for (const name of shippedAgents()) {
    const text = readFileSync(join(root, ".opencode/agents", `${name}.md`), "utf8");
    assert.equal(frontmatterValue(text, "model"), undefined, name);
  }
});

test("applyAgentSettings replaces a line, adds a missing one in place and leaves the body alone", () => {
  const text = "---\nname: a\ntools: Read\nmodel: sonnet\ncolor: red\n---\n\nBody with model: x\n";
  assert.equal(applyAgentSettings(text, { model: "opus", effort: "low" }), "---\nname: a\ntools: Read\nmodel: opus\neffort: low\ncolor: red\n---\n\nBody with model: x\n");
  // neither line there: model and effort go in front of color, in that order
  const bare = "---\nname: a\ncolor: red\n---\nBody\n";
  assert.equal(applyAgentSettings(bare, { model: "haiku", effort: "high" }), "---\nname: a\nmodel: haiku\neffort: high\ncolor: red\n---\nBody\n");
  // a multi-line description is not mistaken for a key
  const folded = "---\nname: a\ndescription: x\n  model: not this\nmodel: sonnet\n---\n";
  assert.equal(frontmatterValue(applyAgentSettings(folded, { model: "opus" }), "model"), "opus");
  assert.equal(applyAgentSettings("no frontmatter\n", { model: "opus" }), "no frontmatter\n");
});

test("agentSettingProblems names what is wrong and accepts what the docs allow", () => {
  const known = ["story-worker", "researcher"];
  assert.deepEqual(agentSettingProblems(undefined, known), []);
  assert.deepEqual(agentSettingProblems({ "story-worker": { model: "claude-opus-5-5", effort: "xhigh" }, researcher: { model: "inherit" } }, known), []);
  const bad = agentSettingProblems({ nobody: { model: "opus" }, "story-worker": { model: "opus\ntools: *", effort: "extreme", tools: "Bash" }, researcher: "opus" }, known);
  assert.deepEqual(bad.map((p) => `${p.agent}/${p.key}`), ["nobody/null", "story-worker/model", "story-worker/effort", "story-worker/tools", "researcher/null"]);
  assert.equal(agentSettingProblems([], known).length, 1);
  assert.deepEqual(validSettings({ model: "opus", effort: "extreme" }, "story-worker", known), { model: "opus" });
});

test("an override is written by init and upgrade, keeps the manifest hash true and does not conflict", () => {
  const dir = project();
  const shipped = agentFile(dir, "story-worker");
  assert.equal(frontmatterValue(shipped, "model"), "sonnet");

  setAgents(dir, { "story-worker": { model: "opus", effort: "xhigh" }, researcher: { effort: "low" } });
  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.doesNotMatch(upgrade.out, /conflict/);
  const worker = agentFile(dir, "story-worker");
  assert.equal(frontmatterValue(worker, "model"), "opus");
  assert.equal(frontmatterValue(worker, "effort"), "xhigh");
  assert.equal(frontmatterValue(agentFile(dir, "researcher"), "model"), "sonnet", "only the given key changes");
  assert.equal(frontmatterValue(agentFile(dir, "researcher"), "effort"), "low");
  // the prompt, tools and hooks are the shipped ones
  assert.equal(worker.replace(/^model: .*\n/m, "").replace(/^effort: .*\n/m, ""), shipped.replace(/^model: .*\n/m, "").replace(/^effort: .*\n/m, ""));

  const manifest = JSON.parse(readFileSync(join(dir, ".claude/install.json"), "utf8"));
  assert.equal(manifest.files[".claude/agents/story-worker.md"], sha(worker));

  // a second upgrade changes nothing; removing the block goes back to the shipped file
  assert.doesNotMatch(run(["upgrade", dir, "--no-install"]).out, /conflict|update\s+\.claude\/agents/);
  setAgents(dir, undefined);
  const back = run(["upgrade", dir, "--no-install"]);
  assert.doesNotMatch(back.out, /conflict/);
  assert.equal(agentFile(dir, "story-worker"), shipped);
});

test("an invalid override is reported and ignored; doctor fails on it and warns about one not applied yet", () => {
  const dir = project();
  setAgents(dir, { "story-worker": { model: "opus", effort: "extreme" }, nobody: {} });
  const doctor = run(["doctor", dir]);
  assert.equal(doctor.code, 1);
  assert.match(doctor.out, /✗ Agent model and effort/);
  assert.match(doctor.out, /story-worker\.effort: effort "extreme"/);
  assert.match(doctor.out, /agents\.nobody: no shipped agent/);

  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.match(upgrade.out, /project\.json agents\.story-worker: effort "extreme"/);
  const worker = agentFile(dir, "story-worker");
  assert.equal(frontmatterValue(worker, "model"), "opus", "the valid key still applies");
  assert.equal(frontmatterValue(worker, "effort"), "high", "the invalid one leaves the shipped value");

  const fresh = project();
  setAgents(fresh, { researcher: { model: "opus" } });
  const out = run(["doctor", fresh]).out;
  assert.match(out, /! Agent model and effort applied {2}\(researcher\.model differ from project\.json – run upgrade\)/);
  assert.match(out, /✓ Agent model and effort {2}\(set in project\.json\)/);
});
