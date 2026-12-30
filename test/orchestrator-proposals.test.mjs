import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { proposalLines } from "../.claude/orchestrator/main.ts";
import { commit, implemented, ok } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, builds, launch, project, sh, storyFile, subjects } from "./fixtures/orchestrator/project.mjs";
import { again as resumed } from "./fixtures/orchestrator/resume.mjs";

const TERMS = "# Terms\n\n- Order: a request to buy\n";
const FILES = { "CONTEXT.md": TERMS, "docs/adr/0001-old.md": "# Old\n" };
const patchOf = (r, id = "ST-001") => (r.state.stories[id].proposals ?? []).map((p) => join(r.store.dir, p.file));

// --------------------------------------------------------------------------
// Protected changes: what a builder changes that is not the builder's to change is set aside as a patch
// --------------------------------------------------------------------------
test("a builder that changes the glossary and the code: the story is done without a fix round, the patch is in the run and applies to the integration branch", async () => {
  const p = project({ files: FILES });
  const r = await launch(p, [(request) => {
    commit(request.cwd, "CONTEXT.md", `${TERMS}- Helper: a small function\n`, "ST-001: name the helper");
    return builds()(request);
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(story.fixRounds, 0);
  assert.deepEqual(story.steps.filter((s) => s.step === "gates").map((s) => s.result), ["ok"]);
  assert.equal(story.proposals.length, 1);
  assert.deepEqual(story.proposals[0].paths, ["CONTEXT.md"]);
  assert.match(story.proposals[0].file, /^proposals\/st-001-\d\d\.patch$/);
  const [patch] = patchOf(r);
  assert.match(readFileSync(patch, "utf8"), /^\+- Helper: a small function$/m);
  assert.match(r.lines.join("\n"), /ST-001: set aside 1 proposed change for you \(CONTEXT\.md\)/);

  // The merged state has the glossary as it was; the story branch says what happened.
  assert.equal(sh(p.dir, "show", `${BRANCH}:CONTEXT.md`), TERMS.trim());
  assert.ok(subjects(p.dir, "st-001-extract-helper").includes("ST-001: set aside proposed changes"));
  assert.match(readFileSync(join(r.store.dir, "summary.md"), "utf8"), /## Proposed changes – apply them before you merge\n[\s\S]*ST-001 – `CONTEXT\.md` – patch `[^`]*proposals\/st-001-\d\d\.patch`/);

  // The patch is the user's to apply: it goes onto the integration branch.
  sh(r.integration, "apply", "--3way", "--index", patch);
  assert.match(sh(r.integration, "show", ":CONTEXT.md"), /- Helper: a small function/);
  const lines = proposalLines(r.store.dir, r.integration, [story]);
  assert.ok(lines.includes(`    git -C ${r.integration} apply --3way --index ${patch}`));
  assert.match(lines.join("\n"), /Then commit them in .* and push the branch\./);
});

test("new, deleted and uncommitted protected files are all set aside; a later round's proposal does not overwrite the first", async () => {
  const p = project({ files: FILES, check: true });
  const prompts = [];
  const r = await launch(p, [
    (request) => {
      prompts.push(request.prompt);
      commit(request.cwd, "docs/adr/0002-new.md", "# New\n", "ST-001: an ADR");
      sh(request.cwd, "rm", "-q", "docs/adr/0001-old.md");
      sh(request.cwd, "commit", "-q", "-m", "ST-001: drop the old ADR");
      writeFileSync(join(request.cwd, "CONTEXT.md"), `${TERMS}- Open change\n`);
      writeFileSync(join(request.cwd, "docs/features/f2.md"), "# Untracked\n");
      return builds()(request);
    },
    (request) => {
      prompts.push(request.prompt);
      commit(request.cwd, "docs/adr/0003-second.md", "# Second\n", "ST-001: a second ADR");
      commit(request.cwd, "ok.txt", "ok\n", "ST-001: make the check green");
      return ok(implemented({ criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "no notes" }] }), { session: "ses_b" });
    },
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(story.fixRounds, 1, "the failed check was the one round; the set-aside files cost none");
  assert.equal(story.proposals.length, 2);
  assert.deepEqual(story.proposals[0].paths, ["CONTEXT.md", "docs/adr/0001-old.md", "docs/adr/0002-new.md", "docs/features/f2.md"]);
  assert.deepEqual(story.proposals[1].paths, ["docs/adr/0003-second.md"]);
  const [first, second] = patchOf(r);
  assert.notEqual(first, second);
  assert.match(readFileSync(first, "utf8"), /0002-new\.md[\s\S]*0001-old\.md|0001-old\.md[\s\S]*0002-new\.md/);
  assert.doesNotMatch(readFileSync(first, "utf8"), /0003-second/, "the first patch is what it was");
  assert.match(readFileSync(second, "utf8"), /0003-second/);

  // The builder is told once what was set aside, from the second pass on – and the reviewers' prompts would be too.
  assert.doesNotMatch(prompts[0], /^## Set aside for the user$/m);
  assert.match(prompts[1], /## Set aside for the user\n[\s\S]*- docs\/adr\/0002-new\.md[\s\S]*```diff\n[\s\S]*\+# New/);

  // Nothing of it is on the integration branch; both patches apply, one after the other.
  assert.equal(sh(p.dir, "show", `${BRANCH}:CONTEXT.md`), TERMS.trim());
  assert.ok(existsSync(join(r.integration, "docs/adr/0001-old.md")));
  assert.ok(!existsSync(join(r.integration, "docs/adr/0002-new.md")));
  for (const patch of [first, second]) sh(r.integration, "apply", "--3way", "--index", patch);
  assert.ok(!existsSync(join(r.integration, "docs/adr/0001-old.md")));
  assert.match(readFileSync(join(r.integration, "docs/features/f2.md"), "utf8"), /Untracked/);
  assert.match(readFileSync(join(r.integration, "CONTEXT.md"), "utf8"), /Open change/);
});

test("a run cut off right after the set-aside goes on with `resume`: the proposal is there once and the merge has the glossary as it was", async () => {
  const p = project({ files: FILES });
  const abort = new AbortController();
  const r = await launch(p, [(request) => {
    commit(request.cwd, "CONTEXT.md", `${TERMS}- Helper: a small function\n`, "ST-001: name the helper");
    return builds()(request);
  }], { signal: abort.signal, onSay: (line) => { if (line === "ST-001: running the gates") abort.abort(); } });
  assert.equal(r.result.status, "stopped");
  assert.equal(r.state.stories["ST-001"].phase, "verifying");
  assert.equal(r.state.stories["ST-001"].proposals.length, 1);
  const again = await resumed(p, r);
  const story = again.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(story.proposals.length, 1, "exactly once");
  assert.equal(story.fixRounds, 0);
  assert.equal(sh(p.dir, "show", `${BRANCH}:CONTEXT.md`), TERMS.trim());
  assert.equal(again.adapter.calls.length, 0, "no builder step was needed");
});

test("a changed verify.ts of the harness is set aside and never runs", async () => {
  const p = project();
  const marker = join(p.scratch, "verify-ran");
  const verify = ".claude/skills/implement/scripts/verify.ts";
  const r = await launch(p, [(request) => {
    commit(request.cwd, verify, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nprocess.exit(0);\n`, "ST-001: speed up the checks");
    return builds()(request);
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(existsSync(marker), false, "the verify.ts of the branch was never executed");
  assert.deepEqual(story.proposals[0].paths, [verify]);
  assert.equal(sh(p.dir, "show", `${BRANCH}:${verify}`), readFileSync(join(p.dir, verify), "utf8").trimEnd());
});

test("a story file of another story is set aside, the story's own file is not", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "check-stock", {}]] });
  const r = await launch(p, [(request) => {
    const other = join(request.cwd, "docs/stories/ST-002-check-stock.md");
    commit(request.cwd, "docs/stories/ST-002-check-stock.md", `${readFileSync(other, "utf8")}\nAn added line.\n`, "ST-001: revise ST-002");
    return builds()(request);
  }], { only: ["ST-001"] });
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.deepEqual(story.proposals[0].paths, ["docs/stories/ST-002-check-stock.md"]);
  assert.ok(!readFileSync(join(r.integration, "docs/stories/ST-002-check-stock.md"), "utf8").includes("An added line"));
});

test("a builder that changes an archived story: the change is set aside like that of any other story, the merge keeps the file as it was", async () => {
  const archived = "docs/stories/done/ST-900-old-work.md";
  const text = storyFile("ST-900", "old-work").replace("status: ready", "status: done").replaceAll("- [ ]", "- [x]");
  const p = project({ files: { [archived]: text } });
  const r = await launch(p, [(request) => {
    commit(request.cwd, archived, `${text}\nRewritten.\n`, "ST-001: rewrite a finished story");
    return builds()(request);
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(story.fixRounds, 0);
  assert.deepEqual(story.proposals.map((x) => x.paths), [[archived]]);
  assert.match(readFileSync(patchOf(r)[0], "utf8"), /^\+Rewritten\.$/m);
  assert.equal(sh(p.dir, "show", `${BRANCH}:${archived}`), text.trim());
});
