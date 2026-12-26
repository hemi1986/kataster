import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { changePairs, inScope, packageOf } from "../.claude/lib/change-pairs.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const times = (n, ...files) => Array.from({ length: n }, () => files);
const names = (commits, packages) => changePairs(commits, packages).map((p) => `${p.rarer}+${p.other} ${p.together}/${p.changes}`);

test("a pair needs five common commits and half of the changes of the rarer file", () => {
  assert.deepEqual(names(times(4, "a", "b")), []);
  assert.deepEqual(names(times(5, "a", "b")), ["a+b 5/5"]);
  assert.deepEqual(names([...times(5, "a", "b"), ...times(5, "a"), ...times(20, "b")]), ["a+b 5/10"]);
  assert.deepEqual(names([...times(5, "a", "b"), ...times(6, "a"), ...times(20, "b")]), []);
  assert.deepEqual(names([...times(5, "a", "b"), ...times(3, "a")]), ["b+a 5/5"]);
});

test("a bulk commit counts neither for a pair nor for a file", () => {
  const bulk = (n) => Array.from({ length: n }, (_, i) => `f${String(i).padStart(2, "0")}`);
  assert.equal(changePairs(times(5, ...bulk(31))).length, 0);
  assert.equal(changePairs(times(5, ...bulk(30))).length, 435);
});

test("pairs across packages come first, then the stronger one, and the order does not depend on the input", () => {
  const commits = [...times(9, "p/a", "p/b"), ...times(5, "p/c", "q/d"), ...times(6, "p/e", "p/f")];
  const expected = ["p/c+q/d 5/5", "p/a+p/b 9/9", "p/e+p/f 6/6"];
  assert.deepEqual(names(commits, ["p", "q"]), expected);
  assert.deepEqual(names(commits.toReversed().map((c) => c.toReversed()), ["q", "p"]), expected);
  assert.deepEqual(changePairs(commits, ["p", "q"])[0].packages, ["p", "q"]);
  assert.equal(changePairs(commits)[0].packages, null);
});

test("the package of a file is the deepest directory that holds it", () => {
  assert.equal(packageOf("apps/web/src/a.ts", [".", "apps", "apps/web"]), "apps/web");
  assert.equal(packageOf("apps/website/a.ts", ["apps/web", "."]), ".");
  assert.equal(packageOf("x/a.ts", ["apps"]), null);
});

test("a scope is a directory, a file or a glob", () => {
  for (const scope of ["src/orders", "src/orders/", "src/orders/a.ts", "src/*/a.ts", "src/**"]) assert.equal(inScope("src/orders/a.ts", [scope]), true, scope);
  for (const scope of ["src/order", "src/*.ts"]) assert.equal(inScope("src/orders/a.ts", [scope]), false, scope);
});

function project() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-pairs-test-"));
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  for (const part of ["lib", "skills/adopt/scripts"]) cpSync(join(root, ".claude", part), join(dir, ".claude", part), { recursive: true });
  write(".claude/package.json", '{"type":"module"}');
  write(".gitignore", ".claude/\ndocs/\n");
  const git = (day, ...args) => {
    const date = `${1_700_000_000 + day * 86_400} +0000`;
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8", env });
  };
  git(0, "init", "-q", "-b", "main");
  let n = 0;
  const commit = (day, ...files) => {
    n += 1;
    for (const file of files) write(file, `${n}\n`);
    git(day, "add", "-A");
    git(day, "commit", "-q", "-m", "x");
  };
  const run = (...args) => spawnSync(process.execPath, [join(dir, ".claude/skills/adopt/scripts/change-pairs.ts"), ...args], { cwd: dir, encoding: "utf8" });
  return { dir, write, git, commit, run };
}

test("the script reads the year before HEAD, source files that still exist, and the packages of the map", () => {
  const p = project();
  for (let i = 0; i < 6; i += 1) p.commit(i, "api/old.ts", "api/older.ts");
  for (let i = 0; i < 6; i += 1) p.commit(500 + i, "api/tax é.ts", "web/tax.ts", "api/tax.test.ts", "README.md");
  for (let i = 0; i < 5; i += 1) p.commit(510 + i, "api/gone.ts", "api/kept.ts");
  p.git(520, "rm", "-q", "api/gone.ts");
  p.git(520, "commit", "-q", "-m", "x");
  const plain = p.run();
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /^Files that change together: 1 pair\(s\) · 12 commits with source files in the 365 days before \w+\napi\/tax é\.ts \+ web\/tax\.ts – together in 6 of the 6 changes of the first\n$/);
  assert.equal(p.run().stdout, plain.stdout);

  p.write("docs/architecture/repo-map.json", JSON.stringify({ version: 1, packages: [{ path: "api" }, { path: "web" }] }));
  assert.match(p.run().stdout, /of the first · across packages: api, web\n$/);
  assert.equal(JSON.parse(p.run("--json", "--paths", "./web").stdout).pairs.length, 1);
  assert.equal(JSON.parse(p.run("--json", "--paths", "lib,api/k*").stdout).pairs.length, 0);
});

test("a shallow clone or a missing history is an error, an unknown option a wrong call", () => {
  const p = project();
  assert.match(p.run().stderr, /no git history/);
  assert.equal(p.run().status, 1);
  p.commit(1, "a.ts");
  p.commit(2, "a.ts");
  assert.equal(p.run("--path", "x").status, 2);
  const clone = mkdtempSync(join(tmpdir(), "kataster-pairs-clone-"));
  execFileSync("git", ["clone", "-q", "--depth", "1", pathToFileURL(p.dir).href, clone]);
  cpSync(join(p.dir, ".claude"), join(clone, ".claude"), { recursive: true });
  const r = spawnSync(process.execPath, [join(clone, ".claude/skills/adopt/scripts/change-pairs.ts")], { cwd: clone, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /shallow clone/);
});

test("the analyst of both harnesses and the architecture skill call it", () => {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const rule = (path) => /\*\*With the history in your lens\*\*[\s\S]*?\n\n/.exec(read(path))?.[0];
  assert.match(rule(".claude/agents/repo-analyst.md"), /change-pairs\.ts --paths/);
  assert.equal(rule(".opencode/agents/repo-analyst.md"), rule(".claude/agents/repo-analyst.md"));
  assert.match(read(".claude/skills/improve-codebase-architecture/SKILL.md"), /change-pairs\.ts/);
});
