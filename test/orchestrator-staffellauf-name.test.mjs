import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { builds, launch, project, run, sh } from "./fixtures/orchestrator/project.mjs";
import { fakeGh, hook, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// --------------------------------------------------------------------------
// T16b: one name, `kataster staffellauf`; `kataster run` is an alias; a run from before the rename goes on under its branch
// --------------------------------------------------------------------------
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const both = (p, args, env = {}) => ({ name: run(p, args, env), alias: run(p, args, env, "run") });
const same = ({ name, alias }, what) => {
  assert.equal(alias.stdout, name.stdout, `${what}: stdout`);
  assert.equal(alias.stderr, name.stderr, `${what}: stderr`);
  assert.equal(alias.status, name.status, `${what}: exit code`);
};

test("`run` and `staffellauf` give the same stdout, stderr and exit code for --dry-run, status and wrong use", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "check-stock", { risk: "medium" }]] });
  const dry = both(p, ["--dry-run"]);
  assert.equal(dry.name.status, 0, `${dry.name.stdout}${dry.name.stderr}`);
  assert.match(dry.name.stdout, /ST-001/);
  same(dry, "--dry-run");
  same(both(p, ["--check"]), "--check");
  same(both(p, ["status"]), "status without a run");

  await launch(p, [builds()]);
  const status = both(p, ["status"]);
  assert.equal(status.name.status, 0, `${status.name.stdout}${status.name.stderr}`);
  assert.match(status.name.stdout, /Run 2026-12-15 on staffellauf\/2026-12-15/);
  same(status, "status");
  same(both(p, ["status", "--json"]), "status --json");

  for (const args of [["--parallel", "5"], ["--stories", "nope"], ["--bogus"], ["frobnicate"], ["retry"], ["resume", "--bogus"]]) {
    const wrong = both(p, args);
    assert.equal(wrong.name.status, 2, `${args.join(" ")}: ${wrong.name.stdout}${wrong.name.stderr}`);
    same(wrong, `wrong use ${args.join(" ")}`);
  }
  // the same refusal inside a harness session
  same(both(p, [], { CLAUDECODE: "1" }), "inside a harness session");
});

test("a stored run on `marathon/<date>` resumes, finishes and pushes that branch", async () => {
  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, { createUrl: "https://github.example/shop/pull/12" });
  hook(p, "pre-push", 'echo "no push today" >&2\nexit 1');
  const r = await launch(p, [builds()]);
  assert.equal(r.result.stop.reason, "finish-failed");
  assert.equal(r.state.integrationBranch, "staffellauf/2026-12-15");

  // the run as an installation from before the rename left it: the branch and the state say `marathon/`
  sh(p.dir, "branch", "-m", "staffellauf/2026-12-15", "marathon/2026-12-15");
  r.store.update((state) => ({ ...state, integrationBranch: "marathon/2026-12-15" }));
  rmSync(join(p.dir, ".git", "hooks", "pre-push"));

  const next = await again(p, r, { script: [] });
  assert.equal(next.prepared.ok, true, JSON.stringify(next.prepared));
  assert.equal(next.result.status, "finished", JSON.stringify(next.result));
  assert.equal(next.adapter.calls.length, 0);
  assert.equal(next.state.integrationBranch, "marathon/2026-12-15");
  assert.equal(sh(bare, "rev-parse", "refs/heads/marathon/2026-12-15"), sh(p.dir, "rev-parse", "marathon/2026-12-15"));
  assert.equal(sh(bare, "branch", "--list", "staffellauf/*"), "", "nothing of the new name is pushed");
  assert.equal(next.state.pr, "https://github.example/shop/pull/12");
  assert.ok(gh.calls().length > 0);
});

// --------------------------------------------------------------------------
// The texts
// --------------------------------------------------------------------------
const SKIP = new Set(["node_modules", ".git"]);
function files(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else out.push(path);
  }
  return out;
}

test("`kataster run` occurs in the payload, src, guide and README.md only in the notes on the alias", () => {
  const found = [];
  for (const base of [".claude", ".opencode", "templates", "src", "guide", "README.md", "AGENTS.md"]) {
    const path = join(root, base);
    for (const file of statSync(path).isDirectory() ? files(path) : [path]) {
      if (!/\.(md|mjs|ts|json|jsonc|txt)$/.test(file)) continue;
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        if (/kataster run\b/.test(line)) found.push(`${relative(root, file)}:${i + 1}: ${line.trim()}`);
      });
    }
  }
  const stray = found.filter((l) => !/alias/.test(l));
  assert.deepEqual(stray, [], "only the notes on the alias may say `kataster run`");
  assert.ok(found.length >= 1 && found.length <= 3, `the alias is named once or twice, not everywhere:\n${found.join("\n")}`);
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.equal(readme.match(/`kataster run` is an alias/g)?.length, 1, "README.md names the alias once");
});
