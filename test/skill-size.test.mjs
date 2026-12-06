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
};

test("the implement and marathon skills keep to their sizes", () => {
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
      if (name === "SKILL.md" || name === "CONTEXT.md" || name === "AGENTS.md" || name === "README.md") continue;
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
  for (const path of Object.keys(manifest.files).filter((p) => /skills\/(implement|marathon)\/[A-Z]+\.md$/.test(p) && !p.endsWith("SKILL.md"))) {
    spawnSync("rm", ["-f", join(dir, path)]);
    delete manifest.files[path];
  }
  writeFileSync(join(dir, ".claude", "install.json"), JSON.stringify(manifest, null, 2), "utf8");
  const upgrade = spawnSync(process.execPath, [cli, "upgrade", dir, "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(upgrade.status, 0, `${upgrade.stdout}${upgrade.stderr}`);
  assert.match(upgrade.stdout, /create\s+\.claude\/skills\/implement\/WORKER\.md/);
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
