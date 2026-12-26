import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { healthFindings, healthLimits, isHealthSource, pairFunctions, parseLizardCsv } from "../.claude/lib/health.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fn = (name, complexity, lines = 10, more = {}) => ({ path: "src/a.ts", name, line: 1, complexity, lines, tokens: lines * 5, ...more });
const limits = { complexity: 15, lines: 80 };
const worse = (before, after) => healthFindings(before, after, limits).map((f) => `${f.name}:${f.over}`);

test("the CSV of lizard is read with and without its header, and anything else counts as unreadable", () => {
  const row = '25,6,148,1,30,"glob@11-40@/t/0.ts","/t/0.ts","glob","glob ( a , ""b"" )",11,40';
  const expected = [{ path: "/t/0.ts", name: "glob", line: 11, complexity: 6, lines: 25, tokens: 148 }];
  assert.deepEqual(parseLizardCsv(`${row}\r\n`), { functions: expected, unreadable: 0 });
  assert.deepEqual(parseLizardCsv(`NLOC,CCN,token,PARAM,length,location,file,function,long_name,start,end\n${row}\n`), { functions: expected, unreadable: 0 });
  assert.equal(parseLizardCsv("Total nloc 12\n").unreadable, 1);
});

test("a finding is a function that is over a limit and new, crossed it or grew", () => {
  assert.deepEqual(worse([], [fn("a", 16)]), ["a:complexity"]);
  assert.deepEqual(worse([fn("a", 9)], [fn("a", 21)]), ["a:complexity"]);
  assert.deepEqual(worse([fn("a", 20)], [fn("a", 21)]), ["a:complexity"]);
  assert.deepEqual(worse([fn("a", 20)], [fn("a", 20, 12)]), []);
  assert.deepEqual(worse([fn("a", 20)], [fn("a", 18)]), []);
  assert.deepEqual(worse([fn("a", 3)], [fn("a", 15)]), []);
  assert.deepEqual(worse([fn("a", 3, 79)], [fn("a", 3, 81)]), ["a:lines"]);
  assert.deepEqual(worse([fn("a", 3, 90)], [fn("a", 3, 94)]), []);
  assert.deepEqual(worse([fn("a", 3, 90)], [fn("a", 3, 95)]), ["a:lines"]);
});

test("functions of one name are paired by content first, then by order", () => {
  const small = fn("place", 2);
  const large = fn("place", 30, 60);
  assert.deepEqual(worse([small, large], [{ ...large }, { ...small }]), []);
  assert.deepEqual(worse([small, large], [fn("place", 3), { ...small }, { ...large }]), []);
});

test("a function that moved to another file is not new, an anonymous one only when it is unchanged", () => {
  const moved = { path: "src/b.ts" };
  assert.deepEqual(worse([fn("a", 20)], [fn("a", 20, 10, moved)]), []);
  assert.deepEqual(worse([fn("a", 20)], [fn("a", 22, 10, moved)]), ["a:complexity"]);
  assert.equal(pairFunctions([fn("(anonymous)", 20)], [fn("(anonymous)", 20, 10, moved)]).size, 1);
  assert.equal(pairFunctions([fn("(anonymous)", 20)], [fn("(anonymous)", 21, 10, moved)]).size, 0);
});

test("the worst finding comes first and the order does not depend on the input", () => {
  const after = [fn("b", 16), fn("a", 40), fn("c", 16, 10, { path: "src/0.ts" })];
  assert.deepEqual(healthFindings([], after, limits).map((f) => f.name), ["a", "c", "b"]);
  assert.deepEqual(healthFindings([], after.toReversed(), limits).map((f) => f.name), ["a", "c", "b"]);
});

test("the limits come from the profile, an invalid one falls back", () => {
  assert.deepEqual(healthLimits({}), limits);
  assert.deepEqual(healthLimits({ health: { complexity: 10 } }), { complexity: 10, lines: 80 });
  for (const bad of [0, -1, 1.5, "20", null]) assert.deepEqual(healthLimits({ health: { complexity: bad, lines: bad } }), limits);
  for (const bad of [null, [], "x"]) assert.deepEqual(healthLimits({ health: bad }), limits);
});

test("tests, docs, dependencies and other files are not measured", () => {
  for (const path of ["src/a.ts", "app/models/order.rb", "cmd/main.go"]) assert.equal(isHealthSource(path), true, path);
  for (const path of ["src/a.test.ts", "test/a.ts", "docs/a.ts", "node_modules/x/a.js", "src/a.d.ts", "README.md", ".claude/lib/a.ts"]) assert.equal(isHealthSource(path), false, path);
});

const TOOL = `
import { readFileSync } from "node:fs";
let over = false;
for (const file of process.argv.slice(2)) {
  for (const m of readFileSync(file, "utf8").matchAll(/function (\\w+)\\(\\) \\{([^}]*)\\}/g)) {
    const ccn = 1 + m[2].split("if").length - 1;
    over ||= ccn > 15;
    console.log([m[0].split("\\n").length, ccn, m[0].length, 0, 1, '"x"', '"' + file + '"', '"' + m[1] + '"', '"' + m[1] + '( )"', 1, 1].join(","));
  }
}
process.exit(over ? 1 : 0);
`;
const code = (name, ifs) => `function ${name}() {${" if(x);".repeat(ifs)} }\n`;

function project(profile = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kataster-health-test-"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  for (const part of ["lib", "skills/implement/scripts"]) cpSync(join(root, ".claude", part), join(dir, ".claude", part), { recursive: true });
  write(".claude/package.json", '{"type":"module"}');
  write("tool.mjs", TOOL);
  write(".gitignore", ".claude/\ntool.mjs\n");
  write(".claude/project.json", JSON.stringify({ commands: { functions: "node tool.mjs {files}" }, ...profile }));
  git("init", "-q", "-b", "main");
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "x");
  };
  const run = (...args) =>
    spawnSync(process.execPath, [join(dir, ".claude/skills/implement/scripts/code-health.ts"), ...args], { cwd: dir, encoding: "utf8" });
  return { dir, git, write, commit, run };
}

test("the script compares the merge base with the working tree", () => {
  const p = project();
  p.write("src/place.ts", code("place", 8) + code("old", 30));
  p.write("src/$id [x]'s.ts", code("odd", 1));
  p.write("src/gone.ts", code("moved", 20));
  p.commit();
  p.git("switch", "-q", "-c", "story");
  p.write("src/place.ts", code("added", 1) + code("place", 20) + code("old", 30));
  p.write("src/$id [x]'s.ts", code("odd", 17));
  p.git("mv", "src/gone.ts", "src/here.ts");
  p.commit();
  p.write("src/untracked.ts", code("fresh", 25));
  p.write("src/place.test.ts", code("inTest", 40));

  const r = p.run();
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split("\n");
  assert.match(lines[0], /^Code health against main \(\w{7}\): 3 function\(s\) got worse · 4 file\(s\)$/);
  assert.deepEqual(lines.slice(1), [
    "src/untracked.ts:1 fresh – new, complexity 26",
    "src/place.ts:1 place – complexity 9 → 21",
    "src/$id [x]'s.ts:1 odd – complexity 2 → 18",
  ]);
  assert.equal(p.run().stdout, r.stdout);

  const json = JSON.parse(p.run("--json", "--base", "main").stdout);
  assert.deepEqual(json.overLimit, { before: 2, after: 5 });
  assert.equal(json.findings.length, 3);
  assert.deepEqual(json.files.find((f) => f.path === "src/here.ts"), { path: "src/here.ts", before: 1, after: 1 });
});

test("without commands.functions the script names the files that grew", () => {
  const p = project({ commands: {} });
  p.write("src/a.ts", "a\n");
  p.commit();
  p.write("src/a.ts", "a\nb\n\nc\n");
  p.write("src/b.ts", "b\n");
  const r = p.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 of 2 file\(s\) grew · functions not measured, commands\.functions is not set\nsrc\/a\.ts – 1 → 3 lines\nsrc\/b\.ts – new, 1 lines\n$/);
});

test("a tool that is missing or prints something else is an error, never a clean result", () => {
  for (const [functions, message] of [["no-such-tool-xyz {files}", /commands\.functions failed/], ["echo hello", /not the CSV of lizard/]]) {
    const p = project({ commands: { functions } });
    p.write("src/a.ts", code("a", 1));
    p.commit();
    p.write("src/a.ts", code("a", 2));
    const r = p.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
  }
});

test("a base that does not exist is an error, an unknown option a wrong call", () => {
  const p = project();
  p.write("src/a.ts", "a\n");
  p.commit();
  assert.match(p.run("--base", "nope").stderr, /no common commit with 'nope'/);
  assert.equal(p.run("--base", "nope").status, 1);
  assert.equal(p.run("--bse").status, 2);
  assert.match(p.run().stdout, /no source file changed/);
});

test("the copies the tool reads are removed again", () => {
  const p = project();
  p.write("src/a.ts", code("a", 1));
  p.commit();
  p.write("src/a.ts", code("a", 2));
  const temp = mkdtempSync(join(tmpdir(), "health-temp-"));
  const r = spawnSync(process.execPath, [join(p.dir, ".claude/skills/implement/scripts/code-health.ts")], { cwd: p.dir, encoding: "utf8", env: { ...process.env, TMPDIR: temp } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(temp).filter((name) => name.startsWith("kataster-health-")), []);
  rmSync(temp, { recursive: true });
});

test("the complexity limit of a new project goes from the stack decision to the foundation story", () => {
  const read = (path) => readFileSync(join(root, ".claude/skills", path), "utf8");
  assert.match(read("architect/TECH-STACK.md"), /## A complexity limit for the linter[\s\S]*The user decides the number[\s\S]*Existing code[\s\S]*Propose none/);
  assert.equal(read("bootstrap/SKILL.md").match(/complexity limit/g)?.length, 2);
  assert.match(read("implement/FOUNDATION.md"), /complexity limit goes into the linter only when the story names one/);
});

test("doctor names a limit that is not valid", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-health-doctor-"));
  const cli = (...args) => spawnSync(process.execPath, [join(root, "bin", "kataster.mjs"), ...args], { cwd: dir, encoding: "utf8" });
  const init = cli("init", ".", "--yes", "--no-install");
  assert.equal(init.status, 0, init.stderr);
  const file = join(dir, ".claude", "project.json");
  const profile = JSON.parse(readFileSync(file, "utf8"));
  const doctor = (health) => {
    writeFileSync(file, JSON.stringify({ ...profile, health }));
    return cli("doctor", ".").stdout;
  };
  assert.doesNotMatch(doctor(undefined), /Code health limits/);
  assert.match(doctor({ complexity: 10 }), /Code health limits.*valid/);
  assert.match(doctor({ complexity: "10" }), /health\.complexity "10" is not a whole number/);
  assert.match(doctor([]), /health in \.claude\/project\.json is not an object/);
});

test("the code reviewer of both harnesses runs it as a hint, and the gate a builder runs does not", () => {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const rule = (path) => read(path).split("\n").find((line) => line.includes("code-health.ts"));
  assert.match(rule(".claude/agents/code-reviewer.md"), /code-health\.ts --base <base>`.*never a finding by itself/);
  assert.equal(rule(".opencode/agents/code-reviewer.md"), rule(".claude/agents/code-reviewer.md"));
  for (const path of [".claude/skills/implement/scripts/verify.ts", ".claude/skills/implement/SKILL.md", ".claude/skills/implement/WORKER.md", ".claude/orchestrator/prompts/build.md"])
    assert.doesNotMatch(read(path), /code-health/, path);
});
