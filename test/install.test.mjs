import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ALLOW, OPENCODE_ALLOW, PKG, toolingInstall, toolingManager } from "../src/install.mjs";
import { isOwnRule, matches } from "../src/permissions.mjs";
import { parseJsonc, sha } from "../src/util.mjs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "bin", "kataster.mjs");

function repo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kataster-"));
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  return dir;
}

function run(args, cwd = process.cwd()) {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const json = (dir, path) => JSON.parse(read(dir, path));

test("installs the workflow into an existing repository", () => {
  const dir = repo({
    "package.json": JSON.stringify({ name: "demo", dependencies: { next: "15.0.0", pg: "8.0.0" }, scripts: { test: "vitest", lint: "eslint ." } }),
    "src/index.ts": "export const x = 1;\n",
  });

  const result = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);

  for (const file of [
    ".claude/project.json",
    ".claude/install.json",
    ".claude/settings.json",
    ".claude/skills/adopt/SKILL.md",
    ".claude/skills/bootstrap/SKILL.md",
    ".claude/skills/grilling/SKILL.md",
    ".claude/skills/tdd/simulation.md",
    ".claude/skills/implement/scripts/verify.ts",
    ".claude/skills/user-stories/scripts/lint-story.ts",
    ".claude/skills/user-stories/scripts/interactions.ts",
    ".claude/skills/feature/scripts/intake.ts",
    ".claude/skills/shape/SKILL.md",
    ".claude/skills/prototype/SKILL.md",
    ".claude/skills/prototype/UI.md",
    ".claude/skills/prototype/LOGIC.md",
    ".claude/skills/research/SKILL.md",
    ".claude/skills/research/templates/research.md",
    ".claude/skills/research/scripts/research-check.ts",
    ".claude/agents/researcher.md",
    ".opencode/agents/researcher.md",
    ".opencode/commands/research.md",
    ".claude/skills/backlog/scripts/backlog-push.ts",
    ".claude/skills/backlog/scripts/jira-plan.ts",
    ".claude/lib/config.ts",
    ".claude/lib/backlog.ts",
    ".claude/lib/backlog-github.ts",
    ".claude/lib/backlog-jira.ts",
    ".claude/lib/discovery.ts",
    ".claude/agents/repo-analyst.md",
    ".opencode/agents/repo-analyst.md",
    ".claude/agents/slice-drafter.md",
    ".opencode/agents/slice-drafter.md",
    ".opencode/commands/adopt.md",
    ".opencode/commands/backlog.md",
    ".opencode/commands/shape.md",
    ".claude/skills/marathon/SKILL.md",
    ".claude/skills/marathon/scripts/marathon-state.ts",
    ".claude/lib/marathon.ts",
    ".opencode/commands/marathon.md",
    ".claude/lib/adopt-marathon.ts",
    ".claude/lib/adopt-questions.ts",
    ".claude/skills/adopt/scripts/adopt-plan.ts",
    ".claude/skills/adopt/scripts/adopt-state.ts",
    ".claude/skills/adopt/scripts/adopt-questions.ts",
    ".claude/skills/adopt/scripts/adopt-draft.ts",
    ".opencode/plugins/kataster/index.ts",
    "AGENTS.md",
    "CLAUDE.md",
    "CONTEXT.md",
    "docs/workflow.md",
    "docs/domain/events.yaml",
    "docs/product/vision.md",
    "docs/product/initiatives/README.md",
    "docs/prototypes/README.md",
    "docs/engineering/conventions.md",
    "docs/features/README.md",
    "docs/research/README.md",
    "docs/stories/README.md",
  ]) {
    assert.ok(existsSync(join(dir, file)), `${file} missing`);
  }
  for (const removed of ["product-owner", "requirements-engineer", "lead-dev"]) {
    assert.ok(!existsSync(join(dir, ".claude", "agents", `${removed}.md`)), `${removed} agent must not be installed`);
    assert.ok(!existsSync(join(dir, ".opencode", "agents", `${removed}.md`)), `${removed} agent must not be installed`);
  }

  const profile = json(dir, ".claude/project.json");
  assert.equal(profile.kind, "brownfield");
  assert.equal(profile.name, "demo");
  assert.deepEqual(profile.stack.frameworks, ["Next.js"]);
  assert.deepEqual(profile.stack.databases, ["PostgreSQL"]);
  assert.equal(profile.commands.lint, "npm run lint");
  assert.equal(profile.backlog.provider, "local");
  assert.equal(profile.research.expiryMonths, 12);
  assert.deepEqual(profile.research.gate.risk, ["high"]);
  assert.deepEqual(profile.research.gate.labels, ["security", "auth", "payment", "privacy"]);

  assert.match(read(dir, "CONTEXT.md"), /^# demo/m);
  assert.match(read(dir, "docs/domain/events.yaml"), /domain: demo/);
  assert.match(read(dir, "AGENTS.md"), /kataster:begin/);
  // The block only points to the skills that hold the research and run rules (see base-load.test.mjs).
  assert.match(read(dir, "AGENTS.md"), /\*\*Workflows:\*\*.*`\/research`/);
  assert.match(read(dir, "AGENTS.md"), /translate the English templates/);

  const settings = json(dir, ".claude/settings.json");
  assert.ok(settings.hooks.SessionStart[0].hooks[0].command.includes("session-start.ts"));
  assert.ok(settings.permissions.allow.some((a) => a.includes("validate-events.ts")));
  assert.ok(settings.permissions.allow.includes("Bash(node .claude/skills/research/scripts/*)"));

  const manifest = json(dir, ".claude/install.json");
  assert.equal(manifest.tool, "kataster");
  assert.ok(Object.keys(manifest.files).length > 50);
  for (const file of [".claude/lib/adopt-marathon.ts", ...["plan", "state", "questions", "draft"].map((name) => `.claude/skills/adopt/scripts/adopt-${name}.ts`)]) {
    assert.ok(file in manifest.files, `${file} is not tracked`);
  }
  assert.ok(!(".claude/project.json" in manifest.files), "project content is not managed");
});

test("OpenCode mirrors every Claude Code allow rule", () => {
  assert.equal(OPENCODE_ALLOW.length, ALLOW.length, "every ALLOW entry needs an OpenCode rule");
  for (const rule of OPENCODE_ALLOW) assert.deepEqual(Object.keys(rule), ["action", "resource", "effect"]);
  assert.ok(OPENCODE_ALLOW.some((r) => r.action === "shell" && r.resource === "git status *" && r.effect === "allow"));
  // The shipped template carries the same rules, so a fresh install and an upgrade end up alike.
  const template = parseJsonc(readFileSync(join(PKG, ".opencode", "opencode.jsonc"), "utf8"));
  assert.deepEqual(template.permissions, OPENCODE_ALLOW);
  assert.equal(template.automations, false, "OpenCode automations are off by default");

  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  assert.deepEqual(parseJsonc(read(dir, ".opencode/opencode.jsonc")).permissions, OPENCODE_ALLOW);
  assert.equal(parseJsonc(read(dir, ".opencode/opencode.jsonc")).automations, false);
  assert.deepEqual(json(dir, ".claude/settings.json").permissions.allow, ALLOW);
});

test("merges the OpenCode rules into an existing config: the project's own first, ours once", () => {
  const own = { action: "shell", resource: "*", effect: "ask" };
  // Same rule as ours, other key order – not added twice.
  const dup = { effect: "allow", resource: "git diff *", action: "shell" };
  const dir = repo({
    "package.json": "{}",
    ".opencode/opencode.jsonc": `// ours\n${JSON.stringify({ model: "x/y", permissions: [own, dup] })}`,
  });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const config = parseJsonc(read(dir, ".opencode/opencode.jsonc"));
  assert.equal(config.model, "x/y");
  // A catch-all `ask`: only Kataster's own scripts go after it, everything else in front of it, where the `ask` wins.
  const missing = OPENCODE_ALLOW.filter((r) => r.resource !== "git diff *");
  assert.deepEqual(config.permissions, [...missing.filter((r) => !isOwnRule(r)), own, dup, ...missing.filter(isOwnRule)]);

  // An installation from before the mirror has no rules at all: an upgrade adds every one.
  const old = repo({ "package.json": "{}", ".opencode/opencode.jsonc": JSON.stringify({ watcher: { ignore: ["tmp/**"] } }) });
  assert.equal(run(["init", old, "--yes", "--no-install"]).code, 0);
  const upgraded = parseJsonc(read(old, ".opencode/opencode.jsonc"));
  assert.deepEqual(upgraded.permissions, OPENCODE_ALLOW);
  assert.equal(upgraded.automations, false, "an upgrade turns automations off where the project said nothing");
  assert.ok(upgraded.watcher.ignore.includes("tmp/**"));

  // A project that wants automations keeps them.
  const wants = repo({ "package.json": "{}", ".opencode/opencode.jsonc": JSON.stringify({ automations: true }) });
  assert.equal(run(["init", wants, "--yes", "--no-install"]).code, 0);
  assert.equal(parseJsonc(read(wants, ".opencode/opencode.jsonc")).automations, true);

  // Something other than a rule list is the project's business.
  const odd = repo({ "package.json": "{}", ".opencode/opencode.jsonc": JSON.stringify({ permissions: { shell: "ask" } }) });
  assert.equal(run(["init", odd, "--yes", "--no-install"]).code, 0);
  assert.deepEqual(parseJsonc(read(odd, ".opencode/opencode.jsonc")).permissions, { shell: "ask" });
});

test("an upgrade edits a commented opencode.jsonc in place: comments and formatting stay", () => {
  const own = `{
  // Our model – pinned, see ADR 0007.
  "model": "x/y",

  /* Shell stays behind a prompt here. */
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" }, // catch-all
  ],
  "watcher": {
    "ignore": ["tmp/**"] // scratch output
  }
}
`;
  const dir = repo({ "package.json": "{}", ".opencode/opencode.jsonc": own });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const text = read(dir, ".opencode/opencode.jsonc");
  for (const comment of ["// Our model – pinned, see ADR 0007.", "/* Shell stays behind a prompt here. */", "// catch-all", "// scratch output"]) {
    assert.ok(text.includes(comment), `comment kept: ${comment}`);
  }
  assert.ok(text.startsWith('{\n  // Our model – pinned, see ADR 0007.\n  "model": "x/y",\n\n  /* Shell'), text);
  const config = parseJsonc(text);
  assert.equal(config.automations, false);
  assert.deepEqual(config.permissions, [
    ...OPENCODE_ALLOW.filter((r) => !isOwnRule(r)),
    { action: "shell", resource: "*", effect: "ask" },
    ...OPENCODE_ALLOW.filter(isOwnRule),
  ]);
  assert.ok(config.watcher.ignore.includes("tmp/**") && config.watcher.ignore.includes("**/node_modules/**"));
  // Our rules are written in the style of the project's own: one rule per line.
  assert.match(text, /\n {4}\{ "action": "shell", "resource": "git status \*", "effect": "allow" \},?\n/);
  // The comment in front of the project's catch-all stays with it: ours are inserted above the comment's rule.
  assert.match(text, /"git log \*", "effect": "allow" \},\n {4}\{ "action": "shell", "resource": "\*", "effect": "ask" \}, \/\/ catch-all\n/);

  // A second upgrade has nothing to add and leaves the file byte for byte.
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  assert.equal(read(dir, ".opencode/opencode.jsonc"), text);

  // The shipped template is commented too: an upgrade of a fresh install keeps it as it is.
  const fresh = repo({ "package.json": "{}" });
  assert.equal(run(["init", fresh, "--yes", "--no-install"]).code, 0);
  assert.equal(run(["init", fresh, "--yes", "--no-install"]).code, 0);
  assert.equal(read(fresh, ".opencode/opencode.jsonc"), readFileSync(join(PKG, ".opencode", "opencode.jsonc"), "utf8"));
});

test("detects a greenfield repository and does not touch existing project docs", () => {
  const dir = repo({ "README.md": "# Empty\n", "package.json": "{}" });

  const result = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);
  assert.equal(json(dir, ".claude/project.json").kind, "greenfield");
  assert.ok(existsSync(join(dir, "docs/domain/events.yaml")));
});

test("keeps an existing AGENTS.md and settings.json and merges into them", () => {
  const dir = repo({
    "AGENTS.md": "# Our house rules\n\nUse tabs.\n",
    ".claude/settings.json": JSON.stringify({
      permissions: { allow: ["Bash(ls)"], deny: [] },
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node scripts/own-check.mjs" }] }] },
      env: { FOO: "bar" },
    }),
    "package.json": "{}",
  });

  const result = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);

  const agents = read(dir, "AGENTS.md");
  assert.match(agents, /# Our house rules/);
  assert.match(agents, /Use tabs\./);
  assert.match(agents, /kataster:begin/);

  const settings = json(dir, ".claude/settings.json");
  assert.equal(settings.env.FOO, "bar");
  assert.ok(settings.permissions.allow.includes("Bash(ls)"));
  const pre = settings.hooks.PreToolUse;
  assert.ok(pre.some((entry) => JSON.stringify(entry).includes("own-check.mjs")), "foreign hook kept");
  assert.ok(pre.some((entry) => JSON.stringify(entry).includes("protect-files.ts")), "our hook added");
});

test("imports AGENTS.md from an existing CLAUDE.md and keeps the project's .claude files", () => {
  const dir = repo({
    "CLAUDE.md": "# House rules\n\nUse tabs.\n",
    ".claude/skills/team-skill/SKILL.md": "# Team skill\n",
    ".claude/rules/sql.md": "---\npaths:\n  - \"**/*.sql\"\n---\n# SQL\n",
    "package.json": "{}",
  });

  const result = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);

  const claude = read(dir, "CLAUDE.md");
  assert.match(claude, /@AGENTS\.md/);
  assert.match(claude, /# House rules/);
  assert.match(claude, /Use tabs\./);
  assert.equal((claude.match(/@AGENTS\.md/g) ?? []).length, 1);

  assert.match(read(dir, ".claude/skills/team-skill/SKILL.md"), /Team skill/);
  assert.match(read(dir, ".claude/rules/sql.md"), /paths:/);

  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.equal((read(dir, "CLAUDE.md").match(/@AGENTS\.md/g) ?? []).length, 1);
  assert.match(read(dir, "CLAUDE.md"), /Use tabs\./);
});

test("is idempotent and upgrades without clobbering local edits", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);

  const skill = join(dir, ".claude/skills/grilling/SKILL.md");
  writeFileSync(skill, `${readFileSync(skill, "utf8")}\nLocal note.\n`, "utf8");

  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.match(upgrade.out, /conflict/);
  assert.match(readFileSync(skill, "utf8"), /Local note\./);

  const forced = run(["upgrade", dir, "--no-install", "--force"]);
  assert.equal(forced.code, 0, forced.out);
  assert.doesNotMatch(readFileSync(skill, "utf8"), /Local note\./);
  assert.ok(existsSync(join(dir, ".kataster/backup")));
});

test("dry run writes nothing", () => {
  const dir = repo({ "package.json": "{}" });
  const result = run(["init", dir, "--yes", "--no-install", "--dry-run"]);
  assert.equal(result.code, 0, result.out);
  assert.ok(!existsSync(join(dir, ".claude")));
  assert.ok(!existsSync(join(dir, "CONTEXT.md")));
});

test("doctor reports a missing installation", () => {
  const dir = repo({ "package.json": "{}" });
  const result = run(["doctor", dir]);
  assert.equal(result.code, 1);
  assert.match(result.out, /Workflow installed/);
});

test("init says when --greenfield overrides the detection", () => {
  const dir = repo({ "package.json": "{}", "src/app.ts": "export const app = 1;\n" });
  const result = run(["init", dir, "--yes", "--no-install", "--greenfield"]);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /Using: greenfield \(--greenfield overrides the detection\)/);
  assert.equal(json(dir, ".claude/project.json").kind, "greenfield");
});

test("init prints the ignore entries the app's tools need, and doctor only warns", () => {
  const dir = repo({ "package.json": "{}", ".prettierrc": "{}", "eslint.config.js": "export default [];\n" });
  const init = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(init.code, 0, init.out);
  assert.match(init.out, /also checks Kataster's own files/);
  assert.match(init.out, /ESLint – eslint\.config\.js:\n\s+\{ ignores: \[".claude\/\*\*", ".opencode\/\*\*"\] \}/);
  assert.equal(read(dir, "eslint.config.js"), "export default [];\n", "init must not touch the config");
  const doctor = run(["doctor", dir]).out;
  assert.match(doctor, /! ESLint ignores Kataster's files/);
  assert.match(doctor, /warning\(s\)/);
  assert.doesNotMatch(doctor, /✗ (ESLint|Prettier)/);
});

test("doctor checks the story branch pattern", () => {
  const dir = repo({ "package.json": "{}" });
  run(["init", dir, "--yes", "--no-install"]);
  assert.equal(json(dir, ".claude/project.json").repo.storyBranch, "{story}");
  assert.match(run(["doctor", dir]).out, /✓ Story branch pattern {2}\(\{story\}\)/);

  const set = (value) => {
    const profile = json(dir, ".claude/project.json");
    profile.repo.storyBranch = value;
    writeFileSync(join(dir, ".claude/project.json"), JSON.stringify(profile), "utf8");
    return run(["doctor", dir]);
  };
  assert.match(set("feature/{story}").out, /✓ Story branch pattern {2}\(feature\/\{story\}\)/);
  for (const invalid of ["feature/", "{story}/{story}", "a b/{story}", "{story}.lock", "", ".x/{story}", "a/.{story}", "x.lock/{story}", "{story}."]) {
    const result = set(invalid);
    assert.equal(result.code, 1);
    assert.match(result.out, /✗ Story branch pattern {2}\(repo\.storyBranch/, invalid);
  }
  // A profile from before the setting is fine: the default applies.
  assert.match(set(undefined).out, /✓ Story branch pattern {2}\(\{story\}\)/);
});

test("doctor checks the heading of the ADR log", () => {
  const dir = repo({ "package.json": "{}" });
  run(["init", dir, "--yes", "--no-install"]);
  assert.equal(json(dir, ".claude/project.json").adr, undefined, "init must not write the key");
  assert.match(run(["doctor", dir]).out, /✓ ADR log heading {2}\(Editorial changes\)/);

  const set = (value) => {
    const profile = json(dir, ".claude/project.json");
    profile.adr = { editorialHeading: value };
    writeFileSync(join(dir, ".claude/project.json"), JSON.stringify(profile), "utf8");
    return run(["doctor", dir]);
  };
  assert.match(set("Redaktionelle Änderungen").out, /✓ ADR log heading {2}\(Redaktionelle Änderungen \(and Editorial changes\)\)/);
  for (const invalid of ["", "   ", "## X", "a\nb", 3, ["x"]]) {
    const result = set(invalid);
    assert.equal(result.code, 1);
    assert.match(result.out, /✗ ADR log heading {2}\(adr\.editorialHeading .*'## Editorial changes' applies/, JSON.stringify(invalid));
  }
});

test("doctor flags ADRs whose status is not in the frontmatter", () => {
  const dir = repo({
    "package.json": "{}",
    "docs/adr/0001-use-events.md": "---\nstatus: accepted\n---\n\n# Use events\n",
    "docs/adr/0002-use-postgres.md": "# Use Postgres\n\n- **Status:** Accepted\n",
  });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const out = run(["doctor", dir]).out;
  assert.match(out, /✗ ADR status in frontmatter\s+\(docs\/adr\/0002-use-postgres\.md –/);
  assert.doesNotMatch(out, /0001-use-events/);
});

test("upgrade migrates an installation made under the old name", () => {
  const dir = repo({
    "package.json": "{}",
    ".claude/project.json": JSON.stringify({ name: "demo", backlog: { provider: "local" } }),
    ".claude/install.json": JSON.stringify({ tool: "laguardia", version: "0.1.0", files: {} }),
    "AGENTS.md": "# demo\n\n<!-- laguardia:begin – managed by laguardia; edits inside are overwritten on upgrade -->\n## demo – agent workflow (La Guardia)\nold block\n<!-- laguardia:end -->\n",
    "CLAUDE.md": "<!-- laguardia:claude:begin – imports the shared workflow; managed by laguardia -->\n@AGENTS.md\n<!-- laguardia:claude:end -->\n",
    ".gitignore": "node_modules/\n.laguardia/\n",
    ".laguardia/backup/old/story.md": "old backup\n",
    ".opencode/plugins/laguardia/index.ts": "// old adapter\n",
  });

  const result = run(["upgrade", dir, "--no-install"]);
  assert.equal(result.code, 0, result.out);

  assert.ok(!existsSync(join(dir, ".laguardia")), "old state directory must be gone");
  assert.equal(read(dir, ".kataster/backup/old/story.md"), "old backup\n");
  assert.ok(!existsSync(join(dir, ".opencode/plugins/laguardia")), "old plugin path must be gone");
  assert.ok(existsSync(join(dir, ".opencode/plugins/kataster/index.ts")));

  const agents = read(dir, "AGENTS.md");
  assert.match(agents, /kataster:begin/);
  assert.doesNotMatch(agents, /laguardia/);
  assert.equal((agents.match(/kataster:begin/g) ?? []).length, 1, "no second managed block");
  assert.match(read(dir, "CLAUDE.md"), /kataster:claude:begin/);

  const ignore = read(dir, ".gitignore");
  assert.match(ignore, /^\.kataster\/$/m);
  assert.doesNotMatch(ignore, /laguardia/);

  assert.equal(json(dir, ".claude/install.json").tool, "kataster");
  assert.match(run(["doctor", dir]).out, /✓ No leftovers from the old name/);
});

test("detects a non-JavaScript stack and fills sensible commands", () => {
  const dir = repo({
    "go.mod": "module example.com/shop\n\ngo 1.24\n",
    "internal/orders/orders.go": "package orders\n",
  });
  const result = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);
  const profile = json(dir, ".claude/project.json");
  assert.equal(profile.kind, "brownfield");
  assert.deepEqual(profile.stack.languages, ["Go"]);
  assert.equal(profile.commands.test, "go test ./...");
  assert.equal(profile.commands.lint, "go vet ./...");
  assert.deepEqual(profile.repo.codeRoots, ["internal"]);
});

test("renders the UI language into the glossary and UX guidelines", () => {
  const dir = repo({ "package.json": "{}" });
  const result = run(["init", dir, "--yes", "--no-install", "--ui-language", "de", "--artifacts", "de"]);
  assert.equal(result.code, 0, result.out);
  assert.match(read(dir, "CONTEXT.md"), /_UI \(de\)_/);
  assert.match(read(dir, "docs/product/ux-guidelines.md"), /UI language: de/);
  assert.equal(json(dir, ".claude/project.json").languages.artifacts, "de");
});

test("configures a Jira backlog for the MCP adapter", () => {
  const dir = repo({ "package.json": "{}" });
  const result = run(["init", dir, "--yes", "--no-install", "--backlog", "jira", "--jira-project", "PROJ"]);
  assert.equal(result.code, 0, result.out);
  const backlog = json(dir, ".claude/project.json").backlog;
  assert.equal(backlog.provider, "jira");
  assert.equal(backlog.jira.project, "PROJ");
  assert.equal(backlog.jira.mcpServer, "mcp-atlassian");
  assert.equal(backlog.jira.statusMap["in-progress"], "In Progress");
  assert.equal(backlog.jira.priorityMap.must, "Highest");
});

test("configures a GitHub backlog", () => {
  const dir = repo({ "package.json": "{}" });
  const result = run(["init", dir, "--yes", "--no-install", "--backlog", "github", "--github-repo", "acme/demo"]);
  assert.equal(result.code, 0, result.out);
  const backlog = json(dir, ".claude/project.json").backlog;
  assert.equal(backlog.provider, "github");
  assert.equal(backlog.github.repo, "acme/demo");
});

test("rejects an unknown backlog backend", () => {
  const dir = repo({ "package.json": "{}" });
  const result = run(["init", dir, "--yes", "--no-install", "--backlog", "linear"]);
  assert.notEqual(result.code, 0);
  assert.match(result.out, /Unknown backlog backend 'linear'/);
});

test("no longer installs extras and rejects the removed --with flag", () => {
  const dir = repo({ "package.json": "{}" });
  const rejected = run(["--with", "shadcn", "init", dir, "--yes"]);
  assert.notEqual(rejected.code, 0);
  assert.match(rejected.out, /--with was removed/);
  // The value after --with must not be read as the target directory.
  assert.equal(existsSync(join(dir, ".claude")), false);

  const installed = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(installed.code, 0, installed.out);
  assert.equal(existsSync(join(dir, ".claude", "skills", "shadcn")), false);
});

test("upgrade drops an extras field left in the profile", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const profilePath = join(dir, ".claude", "project.json");
  const profile = JSON.parse(readFileSync(profilePath, "utf8"));
  profile.workflow.extras = ["shadcn"];
  writeFileSync(profilePath, JSON.stringify(profile, null, 2), "utf8");

  const upgraded = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgraded.code, 0, upgraded.out);
  assert.equal(json(dir, ".claude/project.json").workflow.extras, undefined);
});

test("installs the third-party notices with the payload", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const notices = read(dir, ".claude/THIRD_PARTY_NOTICES.md");
  assert.match(notices, /Matt Pocock/);
  assert.match(notices, /MIT License/);
  assert.match(notices, /skills\/prototype\/SKILL\.md/);
});

test("upgrade prunes the retired agent files", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);

  const manifestPath = join(dir, ".claude", "install.json");
  const obsolete = "---\nname: product-owner\n---\n\nRemoved from the workflow.\n";
  const custom = "---\nname: lead-dev\n---\n\nLocally changed.\n";
  writeFileSync(join(dir, ".claude/agents/product-owner.md"), obsolete, "utf8");
  writeFileSync(join(dir, ".claude/agents/lead-dev.md"), custom, "utf8");

  const manifest = json(dir, ".claude/install.json");
  manifest.files[".claude/agents/product-owner.md"] = sha(obsolete);
  manifest.files[".claude/agents/lead-dev.md"] = sha("---\nname: lead-dev\n---\n\nOriginal.\n");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  const result = run(["upgrade", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);

  assert.ok(!existsSync(join(dir, ".claude/agents/product-owner.md")), "unmodified retired file is removed");
  assert.ok(existsSync(join(dir, ".claude/agents/lead-dev.md")), "locally modified retired file is kept");
  assert.match(result.out, /locally modified/);
  assert.ok(!(".claude/agents/product-owner.md" in json(dir, ".claude/install.json").files), "pruned file leaves the manifest");
  assert.ok(".claude/agents/lead-dev.md" in json(dir, ".claude/install.json").files, "kept file stays tracked");
});

test("upgrade replaces the OpenCode command /backlog-sync with /backlog", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);

  const old = "---\ndescription: Syncs the local story mirror.\n---\n\nLoad the `backlog` skill.\n";
  writeFileSync(join(dir, ".opencode/commands/backlog-sync.md"), old, "utf8");
  const manifest = json(dir, ".claude/install.json");
  manifest.files[".opencode/commands/backlog-sync.md"] = sha(old);
  writeFileSync(join(dir, ".claude", "install.json"), JSON.stringify(manifest, null, 2), "utf8");

  const result = run(["upgrade", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);
  assert.ok(!existsSync(join(dir, ".opencode/commands/backlog-sync.md")), "the old command is removed");
  assert.ok(existsSync(join(dir, ".opencode/commands/backlog.md")), "the new command is installed");
});

test("upgrade keeps files the project deleted, and --restore brings them back", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);

  const removed = ["docs/research/README.md", "docs/stories/README.md", ".claude/package-lock.json"];
  for (const file of removed) rmSync(join(dir, file));

  for (let i = 0; i < 2; i += 1) {
    const upgrade = run(["upgrade", dir, "--no-install"]);
    assert.equal(upgrade.code, 0, upgrade.out);
    assert.match(upgrade.out, /3 file\(s\) not re-created because the project deleted them/);
    for (const file of removed) assert.ok(!existsSync(join(dir, file)), `${file} must stay deleted`);
  }
  const manifest = json(dir, ".claude/install.json");
  assert.deepEqual(manifest.deleted, [".claude/package-lock.json", "docs/research/README.md", "docs/stories/README.md"]);
  assert.ok(!(".claude/package-lock.json" in manifest.files), "a deleted file is no longer tracked");
  assert.ok(manifest.seeded.includes("docs/prototypes/README.md"));

  const doctor = run(["doctor", dir]);
  assert.match(doctor.out, /✓ Deleted workflow files still referenced\s+\(3 deleted on purpose, none referenced\)/);

  const restore = run(["upgrade", dir, "--no-install", "--restore"]);
  assert.equal(restore.code, 0, restore.out);
  for (const file of removed) assert.ok(existsSync(join(dir, file)), `${file} restored`);
  assert.deepEqual(json(dir, ".claude/install.json").deleted, []);
});

test("an installation from before 0.6.3 counts a missing skeleton file as deleted", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const manifestPath = join(dir, ".claude", "install.json");
  const manifest = json(dir, ".claude/install.json");
  delete manifest.seeded;
  delete manifest.deleted;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  rmSync(join(dir, "docs/product/initiatives/README.md"));

  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.ok(!existsSync(join(dir, "docs/product/initiatives/README.md")));
  assert.deepEqual(json(dir, ".claude/install.json").deleted, ["docs/product/initiatives/README.md"]);
});

test("a deleted file the project creates again is its own and is not overwritten", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const skill = join(dir, ".claude/skills/grilling/SKILL.md");
  rmSync(skill);
  assert.equal(run(["upgrade", dir, "--no-install"]).code, 0);
  writeFileSync(skill, "# Our own grilling\n", "utf8");

  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.match(upgrade.out, /conflict\s+\.claude\/skills\/grilling\/SKILL\.md/);
  assert.equal(readFileSync(skill, "utf8"), "# Our own grilling\n");
});

test("doctor fails when a deleted workflow file is still referenced", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  rmSync(join(dir, ".claude/hooks/session-start.ts"));
  assert.equal(run(["upgrade", dir, "--no-install"]).code, 0);
  assert.ok(!existsSync(join(dir, ".claude/hooks/session-start.ts")));

  const doctor = run(["doctor", dir]);
  assert.equal(doctor.code, 1);
  assert.match(doctor.out, /✗ Deleted workflow files still referenced\s+\(\.claude\/hooks\/session-start\.ts \(used by [^)]*\.claude\/settings\.json/);
});

// --------------------------------------------------------------------------
// Local artifacts (reviews and metrics) and the Kataster block in AGENTS.md
// --------------------------------------------------------------------------
const IGNORED = ["docs/reviews/", "docs/stories/metrics/"];
const ignoreLines = (dir, line) => read(dir, ".gitignore").split("\n").filter((l) => l === line).length;
const block = (dir) => /<!-- kataster:begin[\s\S]*<!-- kataster:end -->/.exec(read(dir, "AGENTS.md"))[0];
const edit = (dir, path, change) => writeFileSync(join(dir, path), change(read(dir, path)), "utf8");
const editJson = (dir, path, change) => {
  const value = json(dir, path);
  change(value);
  writeFileSync(join(dir, path), `${JSON.stringify(value, null, 2)}\n`, "utf8");
};
function installed(files = { "package.json": "{}" }, flags = []) {
  const dir = repo(files);
  const result = run(["init", dir, "--yes", "--no-install", ...flags]);
  assert.equal(result.code, 0, result.out);
  return dir;
}
const upgraded = (dir, ...flags) => {
  const result = run(["upgrade", dir, "--no-install", ...flags]);
  assert.equal(result.code, 0, result.out);
  return result.out;
};

test("local artifacts go into .gitignore and the AGENTS.md block", () => {
  const dir = installed();
  editJson(dir, ".claude/project.json", (p) => { p.artifacts = { commitReviews: false, commitMetrics: false }; });
  upgraded(dir);
  for (const line of IGNORED) assert.equal(ignoreLines(dir, line), 1, line);
  assert.match(block(dir), /it stays local \(git ignores it\) – never commit it, never git add -f\./);
  assert.match(block(dir), /Review files in `docs\/reviews\/` stay local \(git ignores them\)/);
  assert.doesNotMatch(block(dir), /commit it with the work|are committed with the story/);

  assert.match(upgraded(dir), /Done: 0 created, 0 updated\./);
  for (const line of IGNORED) assert.equal(ignoreLines(dir, line), 1, line);
});

test("init --local-reviews --local-metrics writes the setting, the ignore lines and the local block", () => {
  const dir = installed({ "package.json": "{}" }, ["--local-reviews", "--local-metrics"]);
  assert.deepEqual(json(dir, ".claude/project.json").artifacts, { commitReviews: false, commitMetrics: false });
  for (const line of IGNORED) assert.equal(ignoreLines(dir, line), 1, line);
  assert.match(block(dir), /it stays local \(git ignores it\)/);
  assert.match(block(dir), /stay local \(git ignores them\)/);

  // One of the two alone.
  const one = installed({ "package.json": "{}" }, ["--local-metrics"]);
  assert.deepEqual(json(one, ".claude/project.json").artifacts, { commitReviews: true, commitMetrics: false });
  assert.equal(ignoreLines(one, "docs/reviews/"), 0);
  assert.equal(ignoreLines(one, "docs/stories/metrics/"), 1);
  assert.match(block(one), /are committed with the story/);
});

test("by default reviews and metrics are committed", () => {
  const dir = installed();
  assert.deepEqual(json(dir, ".claude/project.json").artifacts, { commitReviews: true, commitMetrics: true });
  for (const line of IGNORED) assert.equal(ignoreLines(dir, line), 0, line);
  assert.match(block(dir), /commit it with the work\./);
  assert.match(block(dir), /Review files in `docs\/reviews\/` are committed with the story\./);

  // A profile from before the setting stays as it was.
  editJson(dir, ".claude/project.json", (p) => { delete p.artifacts; });
  upgraded(dir);
  for (const line of IGNORED) assert.equal(ignoreLines(dir, line), 0, line);
  assert.match(block(dir), /commit it with the work\./);
});

test("an edited Kataster block is a conflict, not an update", () => {
  const dir = installed();
  edit(dir, "AGENTS.md", (text) => text.replace("**Never guess:**", "**Never ever guess:**"));
  const edited = read(dir, "AGENTS.md");

  for (let i = 0; i < 2; i += 1) {
    const out = upgraded(dir);
    assert.match(out, /conflict\s+AGENTS\.md\s+Kataster block edited locally/);
    assert.match(out, /- AGENTS\.md \(Kataster block\)/);
    assert.equal(read(dir, "AGENTS.md"), edited);
  }

  const forced = upgraded(dir, "--force");
  assert.doesNotMatch(forced, /conflict/);
  assert.doesNotMatch(read(dir, "AGENTS.md"), /Never ever guess/);
  assert.match(upgraded(dir), /Done: 0 created, 0 updated\./);

  // Text around the block is the project's: it is no conflict.
  edit(dir, "AGENTS.md", (text) => `${text}\n## House rules\n`);
  assert.doesNotMatch(upgraded(dir), /conflict/);
  assert.match(read(dir, "AGENTS.md"), /## House rules/);
});

test("a block from before the block hash is replaced with a backup", () => {
  const dir = installed();
  editJson(dir, ".claude/install.json", (m) => { delete m.blocks; });
  edit(dir, "AGENTS.md", (text) => text.replace("**Never guess:**", "**Never ever guess:**"));
  const edited = block(dir);
  const backups = () => (existsSync(join(dir, ".kataster/backup"))
    ? readdirSync(join(dir, ".kataster/backup")).map((d) => `.kataster/backup/${d}/AGENTS.block.md`).filter((f) => existsSync(join(dir, f)))
    : []);

  const dry = upgraded(dir, "--dry-run");
  assert.equal(backups().length, 0, "a dry run writes no backup");
  assert.match(dry, /Dry run/);

  const out = upgraded(dir);
  assert.doesNotMatch(block(dir), /Never ever guess/);
  const [backup] = backups();
  assert.equal(read(dir, backup), `${edited}\n`);
  assert.ok(out.includes(`the Kataster block in AGENTS.md was replaced; the previous block is in ${backup}`), out);
  assert.ok(json(dir, ".claude/install.json").blocks["AGENTS.md"]);
});

test("a conflict says whether the shipped file changed", () => {
  const dir = installed();
  const key = ".claude/skills/grilling/SKILL.md";
  edit(dir, key, (text) => `${text}\nLocal note.\n`);
  // As if an older version had installed another text.
  editJson(dir, ".claude/install.json", (m) => { m.files[key] = sha("an older version\n"); });

  const first = upgraded(dir);
  assert.match(first, /conflict\s+\.claude\/skills\/grilling\/SKILL\.md\s+locally modified – kept; the shipped file changed since the last upgrade – merge it by hand or use --force/);
  assert.match(first, /1 file\(s\) kept because they were modified locally and the shipped file changed:\n {2}- \.claude\/skills\/grilling\/SKILL\.md/);

  const second = upgraded(dir);
  assert.match(second, /conflict\s+\.claude\/skills\/grilling\/SKILL\.md\s+locally modified – kept; the shipped file did not change/);
  assert.match(second, /1 file\(s\) kept because they were modified locally:\n {2}- \.claude\/skills\/grilling\/SKILL\.md/);
  assert.doesNotMatch(second, /the shipped file changed/);

  // Written again, nothing is remembered about it.
  upgraded(dir, "--force");
  assert.deepEqual(json(dir, ".claude/install.json").offered, {});
});

test("doctor warns when a local artifact directory is not ignored or still tracked", () => {
  const dir = installed({ "package.json": "{}", "docs/reviews/ST-001-code-review.md": "No findings.\n" });
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: dir, encoding: "utf8" }).status, 0, args.join(" "));
  git("init", "-q");
  git("add", "docs/reviews/ST-001-code-review.md");
  editJson(dir, ".claude/project.json", (p) => { p.artifacts = { commitReviews: false, commitMetrics: false }; });

  const before = run(["doctor", dir]).out;
  assert.match(before, /! `artifacts\.commitReviews` is false but git does not ignore `docs\/reviews\/` {2}\(run `kataster upgrade`\)/);
  assert.match(before, /! `artifacts\.commitMetrics` is false but git does not ignore `docs\/stories\/metrics\/`/);
  assert.match(before, /! 1 tracked file\(s\) in `docs\/reviews\/` {2}\(`git rm -r --cached docs\/reviews` stops tracking them\)/);
  assert.doesNotMatch(before, /✗ (`artifacts|\d+ tracked)/);

  upgraded(dir);
  const after = run(["doctor", dir]).out;
  assert.doesNotMatch(after, /git does not ignore/);
  assert.match(after, /1 tracked file\(s\) in `docs\/reviews\/`/);

  git("rm", "-r", "-q", "--cached", "docs/reviews");
  assert.doesNotMatch(run(["doctor", dir]).out, /tracked file\(s\)/);
});

// A new unconditional "commit docs/reviews/" in a skill would fail in a project that keeps the artifacts local.
test("no skill line says to commit an artifact directory without the local case", () => {
  const skills = join(PKG, ".claude", "skills");
  const lines = readdirSync(skills, { recursive: true })
    .filter((file) => String(file).endsWith(".md") && !String(file).includes("node_modules")) // SKILL.md and the files a skill moved cases to
    .flatMap((file) => readFileSync(join(skills, String(file)), "utf8").split("\n").map((line, i) => [`${file}:${i + 1}`, line]));
  const unconditional = lines.filter(([, line]) => /\bcommit\b/i.test(line) && /docs\/(reviews|stories\/metrics)\//.test(line) && !/local|git status lists|uncommitted|Changes only under/i.test(line));
  assert.deepEqual(unconditional, []);
});

test("toolingInstall returns one command line per package manager", () => {
  assert.equal(toolingInstall("npm", { lockfile: true }).display, "npm install --prefix .claude --no-audit --no-fund");
  assert.equal(toolingInstall("npm", { lockfile: false }).display, "npm install --prefix .claude --no-audit --no-fund --no-package-lock");
  assert.equal(toolingInstall("pnpm", { lockfile: false }).display, "pnpm install --dir .claude --ignore-workspace");
  assert.equal(toolingInstall("bun", { lockfile: false }).display, "bun install --cwd .claude");
  for (const manager of ["npm", "pnpm", "bun"]) {
    const { command, args, display } = toolingInstall(manager, { lockfile: true });
    assert.equal([command, ...args].join(" "), display);
  }
});

test("toolingManager takes the project's package manager and falls back to npm", () => {
  assert.equal(toolingManager({ stack: { packageManager: "pnpm" } }), "pnpm");
  assert.equal(toolingManager({ repo: { tooling: { manager: "pnpm" } } }), "pnpm");
  assert.equal(toolingManager({ stack: { packageManager: "go" }, repo: { tooling: { manager: "bun" } } }), "bun");
  assert.equal(toolingManager({ stack: { packageManager: "yarn" } }), "npm");
  assert.equal(toolingManager({}), "npm");
  assert.equal(toolingManager(undefined), "npm");
});

test("a pnpm repository gets no npm lock file, and doctor names the pnpm command", () => {
  const dir = repo({ "package.json": "{}", "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });
  const result = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);

  const lock = ".claude/package-lock.json";
  assert.ok(!existsSync(join(dir, lock)), "no npm lock file");
  const manifest = json(dir, ".claude/install.json");
  assert.ok(!(lock in manifest.files), "not tracked");
  assert.ok(!manifest.deleted.includes(lock), "not counted as deleted");

  assert.match(run(["doctor", dir]).out, /Tooling dependencies {2}\(pnpm install --dir \.claude --ignore-workspace\)/);
  const hook = spawnSync(process.execPath, [join(dir, ".claude/hooks/session-start.ts")], {
    cwd: dir, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  assert.match(hook.stdout, /Tooling dependencies are missing.*`pnpm install --dir \.claude --ignore-workspace`/);
});

test("an upgrade removes the npm lock file once the project installs with pnpm", () => {
  const lock = ".claude/package-lock.json";
  const toPnpm = (dir) => {
    writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
    const profile = json(dir, ".claude/project.json");
    profile.stack.packageManager = "pnpm";
    writeFileSync(join(dir, ".claude/project.json"), JSON.stringify(profile, null, 2), "utf8");
  };

  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  assert.ok(existsSync(join(dir, lock)));
  toPnpm(dir);
  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.match(upgrade.out, /remove\s+\.claude\/package-lock\.json\s+npm lock file – this project installs with pnpm/);
  assert.ok(!existsSync(join(dir, lock)));
  assert.ok(!(lock in json(dir, ".claude/install.json").files));

  // A modified one stays, without a conflict.
  const kept = repo({ "package.json": "{}" });
  assert.equal(run(["init", kept, "--yes", "--no-install"]).code, 0);
  writeFileSync(join(kept, lock), "{}\n", "utf8");
  toPnpm(kept);
  const second = run(["upgrade", kept, "--no-install"]);
  assert.equal(second.code, 0, second.out);
  assert.equal(read(kept, lock), "{}\n");
  assert.doesNotMatch(second.out, /(conflict|remove)\s+\.claude\/package-lock\.json/);
});

// --------------------------------------------------------------------------
// The agents of the adopt marathon: what they may write, in both harnesses
// --------------------------------------------------------------------------
/** A project with the hooks able to run: `path-guard.ts --draft` reads the profile through `yaml`. */
function installedForHooks(profile) {
  const dir = repo({ "package.json": "{}", ...(profile ? { ".claude/project.json": JSON.stringify(profile) } : {}) });
  const result = run(["init", dir, "--yes", "--no-install"]);
  assert.equal(result.code, 0, result.out);
  cpSync(resolve(here, "..", ".claude", "node_modules", "yaml"), join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  return dir;
}

/** Runs the agent's own `PreToolUse` hook line for a write of `path`: true when the write goes through. */
function hookAllows(dir, agent, path) {
  const command = /^ +command: '(.*)'$/m.exec(read(dir, `.claude/agents/${agent}.md`))?.[1];
  assert.ok(command, `${agent} has no hook line`);
  const [, script, args] = /^node "\$CLAUDE_PROJECT_DIR\/([^"]+)" (.+)$/.exec(command);
  const r = spawnSync(process.execPath, [join(dir, script), ...args.split(" ")], {
    cwd: dir,
    encoding: "utf8",
    input: JSON.stringify({ cwd: dir, tool_name: "Write", tool_input: { file_path: path } }),
  });
  assert.ok(r.status === 0 || r.status === 2, `${path}: ${r.stderr}`);
  return r.status === 0;
}

/** The effect of an OpenCode agent's own rules: the last match wins; `undefined` when none matches. */
function openCodeEffect(dir, agent, action, resource) {
  const rules = [...read(dir, `.opencode/agents/${agent}.md`).matchAll(/^  - action: (\S+)\n    resource: (.+)\n    effect: (\S+)$/gm)]
    .map(([, act, res, effect]) => ({ act, res: res.startsWith('"') ? JSON.parse(res) : res, effect }));
  assert.ok(rules.length, `${agent} has no rules`);
  return rules.findLast((rule) => rule.act === action && matches(rule.res, resource))?.effect;
}

const DRAFT_PATHS = {
  "CONTEXT.md": true,
  "docs/domain/events.yaml": true,
  "docs/domain/event-storming.md": true,
  "docs/domain/context-map.as-is.md": true,
  "docs/architecture/data-model.md": true,
  "docs/engineering/conventions.md": true,
  "docs/product/vision.md": true,
  "docs/adr/0007-clock.md": true,
  "libs/billing/invoicing/AGENTS.md": true,
  "apps/shop/CLAUDE.md": true,
  "docs/adr/AGENTS.md": true,
  ".claude/rules/order.md": true,
  ".kataster/adopt/2026-12-07/order/report.json": true,
  "src/services/orderService.ts": false,
  "test/order.test.ts": false,
  "package.json": false,
  "AGENTS.md": false,
  "CLAUDE.md": false,
  ".claude/CLAUDE.md": false,
  ".claude/rules/deep/order.md": false,
  "libs/.cache/AGENTS.md": false,
  ".claude/project.json": false,
  ".kataster/backup/AGENTS.block.md": false,
  "docs/adr/README.md": false,
  "docs/adr/0007-clock/notes.md": false,
  "docs/domain/context-map.md": false,
  "docs/domain/gap-register.md": false,
  "docs/domain/adoption/questions-2026-12-07.json": false,
  "docs/stories/ST-001-order.md": false,
  "docs/stories/AGENTS.md": false,
  "docs/architecture/boundaries.yaml": false,
  "docs/architecture/repo-map.json": false,
  "docs/engineering/checks.yaml": false,
};

test("slice-drafter: isDraftPath, the Claude Code hook and the OpenCode rules give the same verdict", async () => {
  const dir = installedForHooks();
  const { isDraftPath } = await import("../.claude/lib/adopt-marathon.ts");
  assert.ok(Object.keys(DRAFT_PATHS).length >= 20);
  for (const [path, allowed] of Object.entries(DRAFT_PATHS)) {
    assert.equal(isDraftPath(path, ["CONTEXT.md"]), allowed, `isDraftPath: ${path}`);
    assert.equal(hookAllows(dir, "slice-drafter", path), allowed, `path-guard --draft: ${path}`);
    assert.equal(openCodeEffect(dir, "slice-drafter", "edit", path), allowed ? "allow" : "deny", `OpenCode: ${path}`);
  }
  // Outside the repository.
  for (const path of ["../elsewhere/AGENTS.md", "/etc/AGENTS.md"]) {
    assert.equal(hookAllows(dir, "slice-drafter", path), false, path);
    assert.equal(openCodeEffect(dir, "slice-drafter", "edit", path), "deny", path);
  }
});

test("slice-drafter: no subagent, question or web in either harness, and in OpenCode only its own commands", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  assert.match(read(dir, ".claude/agents/slice-drafter.md"), /^tools: Read, Glob, Grep, Write, Edit, Bash$/m);
  const effect = (action, resource) => openCodeEffect(dir, "slice-drafter", action, resource);
  for (const action of ["subagent", "question", "webfetch", "websearch", "skill"]) assert.equal(effect(action, "anything"), "deny", action);
  for (const command of [
    "node .claude/skills/adopt/scripts/adopt-draft.ts start order",
    "node .claude/skills/domain-model/scripts/q.ts term Order",
    "node .claude/skills/event-storming/scripts/validate-events.ts",
    "git log --oneline -5", "git diff", "git status",
  ]) assert.equal(effect("shell", command), "allow", command);
  for (const command of ["git commit -m x", "git reset --hard", "rm -rf src", "node scripts/seed.mjs", "npm test"]) {
    assert.equal(effect("shell", command), "deny", command);
  }
  for (const path of [".claude/agents/slice-drafter.md", ".opencode/agents/slice-drafter.md"]) {
    const text = read(dir, path);
    for (const needle of ["adopt-draft.ts start <slug>", "--revise", "revise.json", ".claude/skills/adopt/SKILL.md", ".claude/skills/adopt/DRAFT.md", "adopt-draft.ts report <slug> --file", "verbatim"]) {
      assert.ok(text.includes(needle), `${path} lacks ${needle}`);
    }
  }
  const body = (path) => read(dir, path).split("\n---\n")[1];
  for (const agent of ["slice-drafter", "repo-analyst"]) assert.equal(body(`.claude/agents/${agent}.md`), body(`.opencode/agents/${agent}.md`), agent);
});

test("repo-analyst may write its report below .kataster/adopt/ and nowhere else, in both harnesses", () => {
  const dir = installedForHooks();
  const paths = {
    ".kataster/adopt/2026-12-07/order/evidence/language.md": true,
    ".kataster/backup/AGENTS.block.md": false,
    ".kataster/adopt/../../src/a.ts": false,
    "CONTEXT.md": false,
    "docs/domain/events.yaml": false,
    "src/index.ts": false,
    "libs/billing/AGENTS.md": false,
  };
  for (const [path, allowed] of Object.entries(paths)) {
    assert.equal(hookAllows(dir, "repo-analyst", path), allowed, `hook: ${path}`);
    // OpenCode judges the resolved path, so a "\.\." never reaches its rules.
    if (!path.includes("..")) assert.equal(openCodeEffect(dir, "repo-analyst", "edit", path), allowed ? "allow" : "deny", `OpenCode: ${path}`);
  }
  assert.match(read(dir, ".claude/agents/repo-analyst.md"), /^tools: Read, Glob, Grep, Bash, Write$/m);
  for (const path of [".claude/agents/repo-analyst.md", ".opencode/agents/repo-analyst.md"]) {
    const text = read(dir, path).replace(/\s+/g, " ");
    assert.match(text, /\*\*You never write\.\*\*/, path);
    assert.match(text, /when the task names a report file below `\.kataster\/adopt\/`, write the report there with the Write tool and answer with one line\. Never write anything else\./, path);
  }
});

test("slice-drafter: the OpenCode rules name the project's glossary files, and an upgrade follows a change", async () => {
  const dir = installedForHooks({ name: "demo", glossary: ["./docs/glossary.md", "libs/billing/TERMS.md", "docs/*.md", "../outside.md"] });
  const { isDraftPath } = await import("../.claude/lib/adopt-marathon.ts");
  const glossary = ["docs/glossary.md", "libs/billing/TERMS.md"];
  for (const path of [...glossary, "CONTEXT.md", "docs/other.md"]) {
    const allowed = isDraftPath(path, glossary);
    assert.equal(hookAllows(dir, "slice-drafter", path), allowed, `hook: ${path}`);
    assert.equal(openCodeEffect(dir, "slice-drafter", "edit", path), allowed ? "allow" : "deny", `OpenCode: ${path}`);
  }
  const key = ".opencode/agents/slice-drafter.md";
  assert.equal(json(dir, ".claude/install.json").files[key], sha(read(dir, key)));

  // Back to the default: the shipped file, without a conflict.
  writeFileSync(join(dir, ".claude/project.json"), JSON.stringify({ ...json(dir, ".claude/project.json"), glossary: undefined }), "utf8");
  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.doesNotMatch(upgrade.out, /conflict/i);
  assert.equal(read(dir, key), readFileSync(resolve(here, "..", key), "utf8"));
});

test("a fresh profile names the orchestrator defaults that matter, and the config loader accepts it", async () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const profile = json(dir, ".claude/project.json");
  assert.deepEqual(profile.orchestrator, { harness: "opencode", maxParallel: 1 });
  const { loadOrchestratorConfig, DEFAULT_ORCHESTRATOR_CONFIG } = await import("../.claude/orchestrator/config.ts");
  const loaded = loadOrchestratorConfig(profile);
  assert.deepEqual(loaded.errors, []);
  assert.deepEqual(loaded.config, DEFAULT_ORCHESTRATOR_CONFIG, "the block says what the defaults say");
  const doctor = run(["doctor", dir]);
  assert.match(doctor.out, /✓ Orchestrator configuration/);
});

test("an upgrade adds no orchestrator block to a project.json, and doctor finds no problem", () => {
  const dir = repo({ "package.json": "{}" });
  assert.equal(run(["init", dir, "--yes", "--no-install"]).code, 0);
  const path = join(dir, ".claude/project.json");
  const profile = json(dir, ".claude/project.json");
  delete profile.orchestrator;
  // The upgrade stamps `workflow.version` and writes the file in the installer's own form; nothing else of it changes.
  const before = `${JSON.stringify(profile, null, 2)}\n`;
  writeFileSync(path, before, "utf8");

  const upgrade = run(["upgrade", dir, "--no-install"]);
  assert.equal(upgrade.code, 0, upgrade.out);
  assert.equal(read(dir, ".claude/project.json"), before, "byte for byte when the file is in the installer's form and current");
  const doctor = run(["doctor", dir]);
  assert.doesNotMatch(doctor.out, /Orchestrator/);

  // An older file in another layout: still no `orchestrator` key, and no other key changes.
  profile.workflow.version = "0.14.0";
  writeFileSync(path, `${JSON.stringify(profile, null, 4)}\n`, "utf8");
  assert.equal(run(["upgrade", dir, "--no-install"]).code, 0);
  const after = json(dir, ".claude/project.json");
  assert.ok(!("orchestrator" in after));
  assert.deepEqual({ ...after, workflow: null }, { ...profile, workflow: null });
});

test("no allow rule names the orchestrator or the command that starts it", () => {
  for (const rule of ALLOW) assert.doesNotMatch(String(rule), /orchestrator\/|staffellauf/, `ALLOW: ${rule}`);
  for (const rule of OPENCODE_ALLOW) assert.doesNotMatch(JSON.stringify(rule), /orchestrator\/|staffellauf/, `OPENCODE_ALLOW: ${JSON.stringify(rule)}`);
});
