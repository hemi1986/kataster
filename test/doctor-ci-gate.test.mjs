import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ciGateFindings, missingInCi } from "../src/ci-gate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = resolve(root, "bin", "kataster.mjs");
const commands = { lint: "npm run lint", typecheck: "npx tsc  --noEmit", test: "npm test" };

function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
}
const temp = () => mkdtempSync(join(tmpdir(), "kataster-ci-gate-"));

test("missingInCi: a command in a CI text is found, one in none of them is missing", () => {
  assert.deepEqual(missingInCi(commands, ["- run: npm run lint\n- run: npx tsc --noEmit\n- run: npm test\n"]), []);
  assert.deepEqual(missingInCi(commands, ["- run: npm run lint\n"]), ["typecheck", "test"]);
  assert.deepEqual(missingInCi(commands, ["- run: NPM TEST\n"]), ["lint", "typecheck", "test"], "case counts");
});

test("missingInCi: `npm run x` is `npm x`, on both sides and for each package manager", () => {
  for (const pm of ["npm", "pnpm", "yarn", "bun"]) {
    assert.deepEqual(missingInCi({ lint: `${pm} run lint` }, [`run: ${pm} lint`]), [], pm);
    assert.deepEqual(missingInCi({ test: `${pm} test` }, [`run: ${pm}  run  test`]), [], pm);
  }
  assert.deepEqual(missingInCi({ test: "pnpm test" }, ["run: yarn test"]), ["test"], "another manager is another command");
});

test("missingInCi: a command inside a longer word or script name is another command", () => {
  assert.deepEqual(missingInCi({ test: "npm test" }, ["run: pnpm test"]), ["test"]);
  assert.deepEqual(missingInCi({ test: "npm test" }, ["run: npm run test:e2e"]), ["test"]);
  assert.deepEqual(missingInCi({ lint: "npm run lint" }, ["run: npm run lint-staged"]), ["lint"]);
  assert.deepEqual(missingInCi({ test: "npm test" }, ["run: npm run test:e2e && npm test -- --coverage"]), []);
  assert.deepEqual(missingInCi({ test: "npm test" }, ['script: ["npm test"]', "sh 'npm test'"]), []);
  assert.deepEqual(missingInCi({ typecheck: "npx tsc --noEmit" }, ["run: npx tsc --noEmit -p ."]), []);
});

test("missingInCi: verify.ts runs the whole gate; commands spread over several files count; e2e and empty ones do not", () => {
  assert.deepEqual(missingInCi(commands, ["x", "run: node .claude/skills/implement/scripts/verify.ts"]), []);
  assert.deepEqual(missingInCi(commands, ["npm lint", "npx tsc --noEmit", "npm test"]), []);
  assert.deepEqual(missingInCi({ lint: " ", test: "npm test", e2e: "npm run e2e", testFile: "npx vitest {file}" }, [""]), ["test"]);
});

test("ciGateFindings: the CI files are named; no CI file or no command is no finding", () => {
  const dir = temp();
  assert.equal(ciGateFindings(dir, { commands }), null, "no CI file");
  write(dir, ".github/workflows/ci.yml", "run: npm run lint\nrun: npx tsc --noEmit\nrun: npm test\n");
  write(dir, ".github/workflows/notes.md", "implement/scripts/verify.ts\n");
  assert.equal(ciGateFindings(dir, { commands: { e2e: "npm run e2e" } }), null, "no command of the gate");
  assert.equal(ciGateFindings(dir, null), null);
  assert.deepEqual(ciGateFindings(dir, { commands }), { ok: true, detail: ".github/workflows/ci.yml: lint, typecheck, test" });
  write(dir, "Jenkinsfile", "sh 'node .claude/skills/implement/scripts/verify.ts'\n");
  assert.deepEqual(ciGateFindings(dir, { commands }), { ok: true, detail: "Jenkinsfile runs verify.ts" });
});

test("ciGateFindings: every kind of CI file is read", () => {
  for (const file of [
    ".github/workflows/a.yaml", ".forgejo/workflows/a.yml", ".gitea/workflows/a.yml", ".gitlab-ci.yml",
    ".circleci/config.yml", "azure-pipelines.yml", "bitbucket-pipelines.yml", "Jenkinsfile",
  ]) {
    const dir = temp();
    write(dir, file, "npm test\n");
    assert.deepEqual(ciGateFindings(dir, { commands: { test: "npm test" } }), { ok: true, detail: `${file}: test` }, file);
  }
});

test("doctor: a command CI does not run is a warning, never a failed check", () => {
  const dir = temp();
  write(dir, "package.json", JSON.stringify({ name: "shop" }));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" });
  const init = run("init", dir, "--yes", "--no-install");
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  // Everything else doctor fails on has to be there, so the exit code is about this check alone.
  cpSync(resolve(root, ".claude", "node_modules", "yaml"), join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  write(dir, "CONTEXT.md", "# Shop\n");
  write(dir, "docs/product/vision.md", "# Vision\n");
  mkdirSync(join(dir, "docs", "stories"), { recursive: true });
  const profile = JSON.parse(readFileSync(join(dir, ".claude", "project.json"), "utf8"));
  write(dir, ".claude/project.json", JSON.stringify({ ...profile, commands: { lint: "npm run lint", test: "npm test" } }, null, 2));

  const without = run("doctor", dir);
  assert.doesNotMatch(without.stdout, /CI runs the gate/);

  write(dir, ".github/workflows/ci.yml", "jobs:\n  test:\n    steps:\n      - run: npm test\n");
  const warned = run("doctor", dir);
  assert.equal(warned.status, 0, `${warned.stdout}${warned.stderr}`);
  assert.match(
    warned.stdout,
    /! CI runs the gate {2}\(`npm run lint` \(commands\.lint\) not found in \.github\/workflows\/ci\.yml – CI and the local verify can disagree/,
  );
  assert.equal(warned.stdout.match(/CI runs the gate/g).length, 1);
});
