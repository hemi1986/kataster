import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { IMPLEMENT_SCHEMA, REVIEW_SCHEMA } from "../.claude/orchestrator/schemas.ts";
import { implementPrompt, reviewPrompt, asidePart } from "../.claude/orchestrator/prompts.ts";
import { patchText, PATCH_MAX, setAside, withProposal } from "../.claude/orchestrator/proposals.ts";
import { commit } from "./fixtures/orchestrator/fake-harness.mjs";
import { sh } from "./fixtures/orchestrator/project.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const TERMS = "# Terms\n\n- Order: a request to buy\n";

// --------------------------------------------------------------------------
// Protected changes, the step by itself and the prompts: no run, only git and text
// --------------------------------------------------------------------------
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-aside-"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.test");
  sh(dir, "config", "user.name", "T");
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "CONTEXT.md"), TERMS);
  writeFileSync(join(dir, "src.ts"), "export {};\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  sh(dir, "checkout", "-q", "-b", "story");
  commit(dir, "CONTEXT.md", `${TERMS}- Helper\n`, "ST-001: a term");
  commit(dir, "src.ts", "export const x = 1;\n", "ST-001: code");
  writeFileSync(join(dir, "CONTEXT.md"), `${TERMS}- Helper\n- Open\n`);
  return dir;
}

test("a crash after the patch and the state, before the branch changes: the same step again leaves one proposal and a clean branch", () => {
  const dir = repo();
  const out = mkdtempSync(join(tmpdir(), "kataster-aside-out-"));
  const patchFile = join(out, "proposals", "st-001-01.patch");
  const stateFile = join(out, "state.json");
  const killed = spawnSync(process.execPath, [resolve(here, "fixtures/orchestrator/set-aside-killed.mjs"), dir, "main", patchFile, stateFile], { encoding: "utf8" });
  assert.equal(killed.signal, "SIGKILL", `${killed.stdout}${killed.stderr}`);
  assert.ok(existsSync(patchFile) && existsSync(stateFile), "the patch and the state were saved before the crash");
  assert.match(sh(dir, "status", "--porcelain"), /CONTEXT\.md/, "the branch was not touched");

  // What the gate step does after `resume`: the same number, so the same file.
  let saved = JSON.parse(readFileSync(stateFile, "utf8"));
  const again = setAside({
    id: "ST-001", worktree: dir, base: "main", patchFile, stateFile: "proposals/st-001-01.patch", at: "2026-12-17T11:00:00.000Z",
    save: (proposal) => { saved = withProposal(saved, proposal); },
    forget: () => {},
  });
  assert.ok(again.ok && again.proposal, JSON.stringify(again));
  assert.equal(saved.length, 1, "the proposal is there exactly once");
  assert.deepEqual(saved[0].paths, ["CONTEXT.md"]);
  assert.equal(sh(dir, "status", "--porcelain"), "");
  assert.equal(sh(dir, "show", "HEAD:CONTEXT.md"), TERMS.trim());
  assert.equal(sh(dir, "log", "-1", "--format=%s"), "ST-001: set aside proposed changes");
  assert.match(readFileSync(patchFile, "utf8"), /\+- Open/);
  assert.match(readFileSync(patchFile, "utf8"), /\+- Helper/);
  // Nothing left to set aside: the step is idempotent.
  assert.deepEqual(setAside({ id: "ST-001", worktree: dir, base: "main", patchFile: join(out, "x.patch"), stateFile: "x", at: "t", save: () => assert.fail("nothing to save"), forget: () => {} }), { ok: true, proposal: null });
  rmSync(dir, { recursive: true, force: true });
});

test("nothing is set aside while a merge stands open, and nothing when no protected path changed", () => {
  const dir = repo();
  const none = (patchFile) => ({ id: "ST-001", worktree: dir, base: "main", patchFile, stateFile: "p", at: "t", save: () => assert.fail("no save"), forget: () => {} });
  const out = mkdtempSync(join(tmpdir(), "kataster-aside-out-"));
  writeFileSync(join(sh(dir, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"), `${sh(dir, "rev-parse", "main")}\n`);
  assert.deepEqual(setAside(none(join(out, "a.patch"))), { ok: true, proposal: null });
  assert.match(sh(dir, "status", "--porcelain"), /CONTEXT\.md/, "untouched");
  rmSync(join(sh(dir, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"));
  sh(dir, "checkout", "--", "CONTEXT.md");
  sh(dir, "reset", "-q", "--hard", "main");
  commit(dir, "src.ts", "export const y = 2;\n", "ST-001: code");
  assert.deepEqual(setAside(none(join(out, "b.patch"))), { ok: true, proposal: null });
  rmSync(dir, { recursive: true, force: true });
});

test("a step that fails takes its proposal back and removes the patch: the gate is red as before", () => {
  const dir = repo();
  const out = mkdtempSync(join(tmpdir(), "kataster-aside-out-"));
  const patchFile = join(out, "proposals", "st-001-01.patch");
  const events = [];
  const input = { id: "ST-001", worktree: dir, base: "main", patchFile, stateFile: "proposals/st-001-01.patch", at: "t", save: (x) => events.push(["save", x.file]), forget: (f) => events.push(["forget", f]) };
  // The commit of the revert is refused by a hook of the project.
  writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho no >&2\nexit 1\n", { mode: 0o755 });
  const refused = setAside(input);
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /^git commit:/);
  assert.deepEqual(events, [["save", "proposals/st-001-01.patch"], ["forget", "proposals/st-001-01.patch"]]);
  assert.equal(existsSync(patchFile), false);

  // A state that cannot be saved: nothing of the branch is touched, no patch stays.
  rmSync(join(dir, ".git", "hooks", "pre-commit"));
  sh(dir, "reset", "-q", "--hard", "HEAD");
  writeFileSync(join(dir, "CONTEXT.md"), `${TERMS}- Helper\n- Again\n`);
  const unsaved = setAside({ ...input, save: () => { throw new Error("disk full"); } });
  assert.deepEqual(unsaved, { ok: false, detail: "the state could not be saved: disk full" });
  assert.equal(existsSync(patchFile), false);
  assert.match(sh(dir, "show", "HEAD:CONTEXT.md"), /Helper/, "the branch is as it was");
  rmSync(dir, { recursive: true, force: true });
});

// --------------------------------------------------------------------------
// The prompts
// --------------------------------------------------------------------------
const ASIDE = [{ paths: ["CONTEXT.md", "docs/adr/0002-new.md"], patch: "diff --git a/CONTEXT.md b/CONTEXT.md\n+- Helper\n" }];
const FACTS = { id: "ST-001", title: "Extract the helper", base: "staffellauf/x", rules: "RULES", contextPack: "PACK", touched: [], untested: [], log: "", status: "", fromSiblings: [], decided: [], diff: { kind: "full", text: "" } };

test("the section names the paths and the patch for the builder – in the short prompt too – and for the reviewers, each with its own words", () => {
  const builder = asidePart(ASIDE, "builder");
  assert.match(builder, /^## Set aside for the user\n\n[^\n]*do not make them again[^\n]*green without them/);
  assert.match(builder, /- CONTEXT\.md\n- docs\/adr\/0002-new\.md\n\n```diff\ndiff --git a\/CONTEXT\.md b\/CONTEXT\.md\n\+- Helper\n```/);
  assert.match(asidePart(ASIDE, "reviewer"), /count as made[^\n]*do not report that they are missing from the branch/);
  assert.equal(asidePart([], "builder"), "");
  assert.equal(asidePart(undefined, "reviewer"), "");
  assert.match(asidePart([{ paths: ["a"], patch: null }], "builder"), /\(the patch cannot be read\)/);

  const opts = { harness: "claude", schema: IMPLEMENT_SCHEMA };
  const short = implementPrompt({ kind: "gates", failed: [] }, { id: "ST-001", title: "t", aside: ASIDE }, { ...opts, full: false });
  assert.match(short, /## Set aside for the user/);
  const full = implementPrompt({ kind: "build" }, { ...FACTS, aside: ASIDE }, { ...opts, full: true });
  assert.ok(full.indexOf("## Set aside for the user") > full.indexOf("## Context pack") && full.indexOf("## Set aside for the user") < full.indexOf("## Output"));
  assert.doesNotMatch(implementPrompt({ kind: "build" }, FACTS, { ...opts, full: true }), /^## Set aside for the user$/m);
  const review = reviewPrompt("code-reviewer", { ...FACTS, aside: ASIDE }, { harness: "claude", schema: REVIEW_SCHEMA, previous: [] });
  assert.match(review, /^## Set aside for the user\n\n[^\n]*count as made/m);
});

test("a patch longer than 20 000 characters is cut at a line and says where the rest is", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-patch-"));
  const file = join(dir, "x.patch");
  writeFileSync(file, `${"+a line of the patch\n".repeat(2000)}`);
  const text = patchText(file);
  assert.ok(text.length < PATCH_MAX + 200);
  assert.match(text, /\+a line of the patch\n… \(\d+ more characters; the patch is .*x\.patch\)\n$/);
  assert.equal(patchText(join(dir, "none.patch")), null);
  writeFileSync(file, "+short\n");
  assert.equal(patchText(file), "+short\n");
  rmSync(dir, { recursive: true, force: true });
});

test("the rules: the builder makes the change in a commit of its own; the reviewers never report it as missing", () => {
  const build = readFileSync(join(here, "..", ".claude/orchestrator/prompts/build.md"), "utf8");
  assert.match(build, /## Changes the user decides on[\s\S]*glossary[\s\S]*ADR[\s\S]*feature spec[\s\S]*another story file, make it in a commit of its own/);
  assert.match(build, /Do not change `\.claude\/`, `\.opencode\/`, `docs\/stories\/OPEN_QUESTIONS\.md`, `AGENTS\.md` or `CLAUDE\.md`\./);
  assert.match(build, /`newTerms` and `adrProposals` are for an idea nobody asked for/);
  const review = readFileSync(join(here, "..", ".claude/orchestrator/prompts/review.md"), "utf8");
  assert.match(review, /never report that it is missing from the branch[\s\S]*revise the dependent stories/);
});
