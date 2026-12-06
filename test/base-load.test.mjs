import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { agentsBlock } from "../src/install.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const words = (text) => text.split(/\s+/).filter(Boolean).length;

// What every turn of every session carries: the descriptions of the skills the model may call, the descriptions of the
// agents and the managed block in AGENTS.md. A description decides when a skill is loaded, so a limit that cuts a
// trigger word is a defect: the table below names what has to stay.
const SKILL_LIMIT = 160;
const AGENT_LIMIT = 200;
const BLOCK_LIMIT = 350;

function frontmatter(path) {
  const text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)\n---/.exec(text);
  assert.ok(match, `${path} has no frontmatter`);
  const fields = {};
  let key = null;
  for (const line of match[1].split("\n")) {
    const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (top && !line.startsWith(" ")) { key = top[1]; fields[key] = top[2]; }
    else if (key) fields[key] += ` ${line.trim()}`;
  }
  return fields;
}

const skillsDir = join(root, ".claude", "skills");
const callable = readdirSync(skillsDir)
  .map((name) => ({ name, fields: frontmatter(join(skillsDir, name, "SKILL.md")) }))
  .filter(({ fields }) => fields["disable-model-invocation"] !== "true");

const TRIGGERS = {
  architect: ["ADR", "technology"],
  "codebase-design": ["deep modules", "seam"],
  "domain-model": ["CONTEXT.md", "aggregates"],
  "engineering-conventions": ["before planning or writing code", "reviews"],
  grilling: ["grill"],
  metrics: ["phase", "cost"],
  prototype: ["prototype", "UX"],
  research: ["researcher", "docs/research"],
  tdd: ["red-green-refactor", "test-first"],
  "user-stories": ["stories", "Gherkin"],
  "ux-design": ["screen", "ux-guidelines"],
  "writing-for-agents": ["skills", "AGENTS.md"],
};

test("the skills the model can call have a short description that still says when to use them", () => {
  assert.deepEqual(callable.map((s) => s.name).sort(), Object.keys(TRIGGERS).sort(), "a skill was added or made user-only: update TRIGGERS");
  for (const { name, fields } of callable) {
    const description = fields.description;
    assert.ok(description.length <= SKILL_LIMIT, `${name}: description has ${description.length} characters, the limit is ${SKILL_LIMIT}`);
    assert.match(description, /\bUse\b|\bRead\b/, `${name}: the description says no when to use the skill`);
    assert.ok(!/: /.test(description), `${name}: a colon followed by a space breaks a plain YAML value`);
    for (const word of TRIGGERS[name]) assert.ok(description.includes(word), `${name}: the description lost its trigger "${word}"`);
  }
});

test("agent descriptions are short and the same in both harnesses", () => {
  const names = readdirSync(join(root, ".claude", "agents")).filter((f) => f.endsWith(".md"));
  assert.ok(names.length >= 7);
  for (const file of names) {
    const claude = frontmatter(join(root, ".claude", "agents", file)).description;
    const opencode = frontmatter(join(root, ".opencode", "agents", file)).description;
    assert.equal(opencode, claude, `${file}: the descriptions differ between the harnesses`);
    assert.ok(claude.length <= AGENT_LIMIT, `${file}: description has ${claude.length} characters, the limit is ${AGENT_LIMIT}`);
    assert.ok(!/: /.test(claude), `${file}: a colon followed by a space breaks a plain YAML value`);
  }
});

test("the AGENTS.md block keeps to its size in every variant and names what has to stay", () => {
  for (const artifacts of [undefined, { commitReviews: false, commitMetrics: false }]) {
    const block = agentsBlock({ name: "demo", artifacts });
    assert.ok(words(block) <= BLOCK_LIMIT, `the block has ${words(block)} words, the limit is ${BLOCK_LIMIT}`);
    for (const topic of ["Profile", "Map", "Never guess", "Language", "1-command rule", "Spec gate", "Traceability", "ADRs", "Gate"]) {
      assert.ok(block.includes(`**${topic}:**`), `the block lost "${topic}"`);
    }
  }
});
