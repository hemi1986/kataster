import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const skills = join(root, ".claude", "skills");

const read = (path) => readFileSync(join(root, path), "utf8");
const words = (text) => text.split(/\s+/).filter(Boolean).length;
const files = (skill) => readdirSync(join(skills, skill)).filter((name) => name.endsWith(".md") && name !== "SKILL.md").sort();

// What a skill costs is what a session reads of it. SKILL.md is the normal path; a case that not every session meets
// lives in its own file, which SKILL.md names where the case starts.
const LIMITS = {
  implement: { "SKILL.md": 2250, "WORKER.md": 1650, "*": 1200 },
  marathon: { "SKILL.md": 2400, "*": 1200 },
  adopt: { "SKILL.md": 3550, "*": 1200 },
};


test("the split skills keep to their sizes", () => {
  for (const [skill, limits] of Object.entries(LIMITS)) {
    for (const name of ["SKILL.md", ...files(skill)]) {
      const size = words(readFileSync(join(skills, skill, name), "utf8"));
      const limit = limits[name] ?? limits["*"];
      assert.ok(size <= limit, `${skill}/${name} has ${size} words, the limit is ${limit}`);
    }
  }
});

test("every file of a split skill is named in its SKILL.md, and every file it names exists", () => {
  for (const skill of Object.keys(LIMITS)) {
    const text = readFileSync(join(skills, skill, "SKILL.md"), "utf8");
    const named = [...new Set([...text.matchAll(/`(?:\.claude\/skills\/(\w[\w-]*)\/)?([A-Z]+\.md)`/g)].map((m) => [m[1] ?? skill, m[2]]))];
    for (const [dir, name] of named) {
      if (["SKILL.md", "CONTEXT.md", "AGENTS.md", "CLAUDE.md", "README.md"].includes(name)) continue;
      assert.ok(existsSync(join(skills, dir, name)), `${skill}/SKILL.md names ${dir}/${name}, which does not exist`);
    }
    for (const name of files(skill)) assert.match(text, new RegExp(`\`${name.replace(".", "\\.")}\``), `${skill}/SKILL.md never names ${name}`);
  }
});

test("a file that moved out of implement/SKILL.md says where the rest of its workflow is", () => {
  const references = (name, ...needles) => {
    const text = read(`.claude/skills/implement/${name}`);
    for (const needle of needles) assert.ok(text.includes(needle), `${name} lacks ${needle}`);
  };
  references("REVIEW.md", "acceptance-tester", "code-reviewer", "story-metrics.ts review");
  references("FINISH.md", "story-status.ts ST-NNN done", "merge start", "Wrap-up");
  references("PROTOTYPE.md", "ux-designer", "prototype/<slug>");
  references("SPIKE.md", "Timebox");
  references("FOUNDATION.md", "conventions.md", "WORKER.md");
  // No step of SKILL.md points at a section that is no longer there.
  const skill = read(".claude/skills/implement/SKILL.md");
  assert.doesNotMatch(skill, /^## (1b|8)\.|^## (Spikes|Foundation stories|Worker mode)/m);
  assert.match(skill, /^## 7\. Done, acceptance and merge – 8\. Wrap-up$/m);
  assert.match(skill, /^## 5\. Review/m);
  assert.match(skill, /^## 6\. Refactor$/m);
  assert.match(skill, /^## When the story is wrong$/m);
});

test("no rule of the worker mode is lost: SKILL.md and WORKER.md still carry every rule AGENTS.md names", () => {
  const text = `${read(".claude/skills/implement/SKILL.md")}\n${read(".claude/skills/implement/WORKER.md")}`.replace(/\s+/g, " ");
  const rules = [
    // the three results and their rank
    ["ready-for-review"], ["returned-to-review"], ["`blocked`"], ["result of equal rank"],
    // an open decision is never made in code; a technical detail is decided with a default and reported
    ["never made in code"], ["`decisions`"], ["conservative"], ["cheap to change"], ["No rule is not a question"],
    // merge blockers
    ["merge-blocker: <kind>"], ["never `skipped`"],
    // the cut: no subagents, no CONTEXT.md / ADR edits, no pull, no tracker, no reviews, no done
    ["start no subagent"], ["`newTerms`"], ["`adrProposals`"], ["`git pull`"], ["--no-tracker"], ["reviewers"],
    ["`done`, the push", "the pull request"],
    // a pass ends committed on the story branch, and the last message is the report
    ["Every pass ends committed"], ["Your last message is that JSON block, verbatim"],
    // continuation: the branch is the memory; findings, decided defaults, skipped ones, open ones
    ["The branch is the memory"], ["decided default"], ["`open`"], ["`skipped`"],
    // the report refuses what the facts contradict; the lease
    ["refuses"], ["`LEASE"],
  ];
  for (const alternatives of rules) {
    assert.ok(alternatives.every((needle) => text.includes(needle)), `the worker rule ${JSON.stringify(alternatives)} is gone`);
  }
  // the same rules, as AGENTS.md names them
  const agents = read("AGENTS.md");
  const bullet = agents.slice(agents.indexOf("- **Worker mode:**"), agents.indexOf("- **Story branch:**"));
  for (const token of ["ready-for-review", "blocked", "returned-to-review"]) {
    assert.ok(bullet.includes(token) && text.includes(token), `${token}`);
  }
});

test("the agents and the commands send a worker to both files, and a marathon orchestrator to the review file", () => {
  for (const path of [".claude/agents/story-worker.md", ".opencode/agents/story-worker.md"]) {
    const text = read(path);
    assert.match(text, /WORKER\.md/, path);
    assert.doesNotMatch(text, /\*\*Worker mode\*\* section/, path);
  }
  assert.match(read(".claude/agents/story-worker.md"), /SKILL\.md` and then `\.claude\/skills\/implement\/WORKER\.md`/);
  assert.match(read(".claude/skills/marathon/SKILL.md"), /\.claude\/skills\/implement\/REVIEW\.md/);
  assert.doesNotMatch(read(".claude/skills/marathon/SKILL.md"), /\*5\. Review\*/);
});

test("the files of the split skills are installed and tracked, and an upgrade brings them to an older install", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-skill-size-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const cli = join(root, "bin", "kataster.mjs");
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  const manifest = JSON.parse(readFileSync(join(dir, ".claude", "install.json"), "utf8"));
  for (const skill of Object.keys(LIMITS)) {
    for (const name of files(skill)) {
      const path = `.claude/skills/${skill}/${name}`;
      assert.ok(existsSync(join(dir, path)), path);
      assert.ok(manifest.files[path], `${path} is not in the manifest`);
    }
  }
  // An older install has only SKILL.md: removing the new files and upgrading puts them back without a conflict.
  for (const path of Object.keys(manifest.files).filter((p) => /skills\/(implement|marathon|adopt)\/[A-Z]+\.md$/.test(p) && !p.endsWith("SKILL.md"))) {
    spawnSync("rm", ["-f", join(dir, path)]);
    delete manifest.files[path];
  }
  writeFileSync(join(dir, ".claude", "install.json"), JSON.stringify(manifest, null, 2), "utf8");
  const upgrade = spawnSync(process.execPath, [cli, "upgrade", dir, "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(upgrade.status, 0, `${upgrade.stdout}${upgrade.stderr}`);
  assert.match(upgrade.stdout, /create\s+\.claude\/skills\/implement\/WORKER\.md/);
  assert.match(upgrade.stdout, /create\s+\.claude\/skills\/adopt\/MARATHON\.md/);
  assert.match(upgrade.stdout, /create\s+\.claude\/skills\/adopt\/ANSWERS\.md/);
  assert.doesNotMatch(upgrade.stdout, /conflict/i);
  assert.ok(existsSync(join(dir, ".claude", "skills", "marathon", "END.md")));
});

test("doctor warns when an edited SKILL.md still has the layout from before the split, and says nothing otherwise", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-skill-layout-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const cli = join(root, "bin", "kataster.mjs");
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  const doctor = () => spawnSync(process.execPath, [cli, "doctor", dir], { cwd: dir, encoding: "utf8" }).stdout;
  assert.doesNotMatch(doctor(), /Skill layout/);

  // a project that edited its SKILL.md keeps the old file through an upgrade: put the old sections back
  const skill = join(dir, ".claude", "skills", "implement", "SKILL.md");
  writeFileSync(skill, `${readFileSync(skill, "utf8")}\n## Worker mode (\`--worker ST-NNN --base <branch>\`)\n\nold text\n`, "utf8");
  const out = doctor();
  assert.match(out, /! Skill layout of implement {2}\(\.claude\/skills\/implement\/SKILL\.md still has the sections from before the split \(Worker mode\)/);
  assert.match(out, /kataster upgrade --force/);
  assert.doesNotMatch(out, /Skill layout of marathon/);
});

// The adopt marathon: its texts live next to the single-slice flow, which stays as it was.
const adopt = (name) => read(`.claude/skills/adopt/${name}`).replaceAll("\r\n", "\n");
const flat = (text) => text.replace(/\s+/g, " ");

test("the hard rules of the adopt marathon are each in SKILL.md, MARATHON.md or DRAFT.md", () => {
  const rules = {
    "SKILL.md": ["Never change production code", "Never present an inference as a fact", "`target` is a user decision", "at most one shared library"],
    "MARATHON.md": [
      "no production code, no tests, no checks, no stories", "never `target`", "`docs/domain/context-map.md` stays untouched",
      "at most one shared library", "with `--stories`", "pushes nothing and opens no pull request", "Phases 4 to 7",
    ],
    "DRAFT.md": [
      "`as-is` with `evidence`", "`unresolved` with an open hotspot", "Never `target`", "Never present an inference as a fact",
      "evidence, or a question", "tests, checks", "stories", "the target map `docs/domain/context-map.md`", "you commit nothing",
    ],
  };
  const all = flat(["SKILL.md", "MARATHON.md", "DRAFT.md"].map(adopt).join("\n"));
  for (const [file, needles] of Object.entries(rules)) {
    // "with `--stories`" is the refusal, which SKILL.md makes.
    for (const needle of needles) assert.ok((needle === "with `--stories`" ? all : flat(adopt(file))).includes(needle), `${file} lacks ${needle}`);
  }
});

test("the adopt texts name only commands and options the scripts have", () => {
  const scripts = join(skills, "adopt", "scripts");
  const found = new Map();
  for (const name of ["SKILL.md", ...files("adopt")]) {
    // A command with its options stands on one line of a code block, or in one code span.
    for (const [, script, command, rest] of adopt(name).matchAll(/adopt-(plan|state|draft|questions)\.ts(?: ([a-z][a-z-]*))?([^`\n]*)/g)) {
      const key = `adopt-${script}.ts ${command ?? ""}`.trim();
      if (!found.has(key)) found.set(key, { script: `adopt-${script}.ts`, command, options: new Set() });
      for (const [option] of rest.matchAll(/--[a-z][a-z-]*/g)) found.get(key).options.add(option);
    }
  }
  assert.ok(found.size >= 10, [...found.keys()].join(", "));
  for (const [key, { script, command, options }] of found) {
    const help = spawnSync(process.execPath, [join(scripts, script), ...(command ? [command] : []), "--help"], { cwd: root, encoding: "utf8" });
    assert.equal(help.status, 0, `${key}: ${help.stderr}`);
    for (const option of options) assert.ok(help.stdout.includes(option), `${key} has no ${option}`);
  }
});

test("RESUME.md has a row for every line a resumed drafting run is answered with", () => {
  const source = read(".claude/skills/adopt/scripts/adopt-state.ts");
  const resumed = source.slice(source.indexOf("function sayResumed"), source.indexOf("\ntry {"));
  const labels = new Set([...resumed.matchAll(/say\("([A-Z]+)"/g)].map((match) => match[1]));
  for (const label of ["RELEASED", "EVIDENCE", "CONTINUE", "REPORT", "COMMIT", "PARK"]) assert.ok(labels.has(label), label);
  const rows = new Set([...adopt("RESUME.md").matchAll(/^\| `([A-Z]+)`/gm)].map((match) => match[1]));
  // SCOPE, LENS and THEN belong to the row above them.
  for (const label of labels) if (!["SCOPE", "LENS", "THEN"].includes(label)) assert.ok(rows.has(label), `RESUME.md has no row for ${label}`);
  for (const label of rows) assert.match(source, new RegExp(`(say\\(|\\? )"${label}"`), `adopt-state.ts never prints ${label}`);
});

test("ANSWERS.md names every command of the answers flow and the phases that finish a slice", () => {
  const text = flat(adopt("ANSWERS.md"));
  const commands = [
    "adopt-state.ts status", "adopt-state.ts answers-start", "adopt-questions.ts sync", "adopt-questions.ts show", "adopt-questions.ts applied", "--also",
    "adopt-questions.ts revise-next", "slice-drafter", "--revise", "adopt-questions.ts merge <slug> --revise", "adopt-questions.ts revise-skip",
    "adopt-questions.ts frontier", "adopt-questions.ts add --file", "adopt-questions.ts closable", "adopt-questions.ts adopted",
    "adopt-questions.ts render", "adopt-questions.ts check", "adopt-state.ts finish", "adopt-state.ts summary", "finish --pr",
    "Phase 5", "Phase 6", "Phase 7", "validate-events.ts", "validate-stories.ts", "git push", "gh pr create", "**once**",
  ];
  for (const command of commands) assert.ok(text.includes(command), `ANSWERS.md lacks ${command}`);
  // An aggregate becomes a target by the user's choice only: no other sentence may bring the word up.
  const sentences = text.split(/(?<=[.:]) /).filter((sentence) => /target/i.test(sentence));
  assert.ok(sentences.length > 0);
  for (const sentence of sentences) assert.match(sentence, /`target` only when the user chose it/);
});

test("the report DRAFT.md shows passes the draft gate", async () => {
  const { draftErrors } = await import("../.claude/lib/adopt-marathon.ts");
  const report = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(adopt("DRAFT.md"))[1]);
  const after = {
    aggregates: [{ id: "AGG-Order", name: "Order", status: "as-is", evidence: ["db/schema.sql:1"] }],
    hotspots: [{ id: "HS-12", question: "Does an order own its lines?", refs: ["AGG-Order"], status: "open" }],
  };
  const errors = draftErrors({
    slug: "order", mode: "draft", report, startCommit: "abc", head: "abc",
    changed: ["docs/domain/events.yaml", "CONTEXT.md", ".claude/rules/order.md"], rendered: [], glossaryPaths: ["CONTEXT.md"],
    invalid: [], before: null, after, glossary: [{ term: "Order", text: "**Order**: what a customer places." }],
    startAdrs: [], adrs: [], added: { ids: ["AGG-Order", "HS-12"], terms: ["Order"] }, reused: { ids: [], terms: [] },
    store: { version: 1, run: "2026-12-07", branch: "adopt/2026-12-07", base: "main", slices: {}, questions: [] },
  });
  assert.deepEqual(errors, []);
});

test("the single-slice flow of adopt/SKILL.md differs from before the marathon only in the routing and one clause", () => {
  // test/fixtures/adopt/single-slice.md: SKILL.md without its frontmatter. Change it with a change to the flow itself.
  const before = read("test/fixtures/adopt/single-slice.md").replaceAll("\r\n", "\n");
  const body = adopt("SKILL.md").replace(/^---\n[\s\S]*?\n---\n/, "");
  const routing = /\*\*A marathon run\*\*[\s\S]*?\n\n/;
  const clause = ";\n`questions-…` files belong to a marathon run";
  assert.match(body, routing);
  assert.ok(body.includes(clause));
  assert.equal(body.replace(routing, "").replace(clause, ""), before);
});
