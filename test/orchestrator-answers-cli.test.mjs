import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { readDoc, storeOf, type } from "./fixtures/orchestrator/answers.mjs";
import { commit, implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { fakeGh, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, builds, fakeOpencode, launch, project, run, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: `kataster staffellauf answers` as a command
// --------------------------------------------------------------------------
test("kataster staffellauf answers: refuses inside a harness session, knows no unknown run, and says when nothing is open", () => {
  const p = project();
  for (const variable of ["CLAUDECODE", "OPENCODE"]) {
    const r = run(p, ["answers"], { [variable]: "1" });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /start it in a terminal of your own/);
  }
  const none = run(p, ["answers"]);
  assert.equal(none.status, 0, `${none.stdout}${none.stderr}`);
  assert.match(none.stdout, /No run has open questions/);
  const unknown = run(p, ["answers", "2026-01-01"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no run '2026-01-01' here/);
  const wrong = run(p, ["answers", "--stories", "ST-001"]);
  assert.equal(wrong.status, 2);
  for (const command of [["answers"], ["resume"], ["retry", "ST-001"]]) {
    const none = run(p, [...command, "--max-stories", "0"]);
    assert.equal(none.status, 2, `${command}: ${none.stderr}`);
    assert.match(none.stderr, /--max-stories must be a whole number from 1 up, is '0'/);
  }
  assert.match(run(p, ["--help"]).stdout, /kataster staffellauf answers \[<run>\]/);
});

test("kataster staffellauf answers: one line per question, nothing applied means exit 0 and no run", async () => {
  const p = project();
  await launch(p, [() => ok(implemented({ result: "blocked", summary: "open", criteria: [], questions: [question()] }))]);
  const r = run(p, ["answers"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^Q-001 ST-001: open$/m);
  assert.match(r.stdout, /No story to continue and nothing applied – no run was started\./);
  assert.ok(!existsSync(join(p.dir, ".claude/state/orchestrator/driver.json")), "the driver's claim is given back");

  // Another driver at work: this process.
  writeFileSync(join(p.dir, ".claude/state/orchestrator/driver.json"), JSON.stringify({ pid: process.pid, host: hostname(), at: "2026-12-16T10:00:00.000Z" }));
  const held = run(p, ["answers"]);
  assert.equal(held.status, 1, `${held.stdout}${held.stderr}`);
  assert.match(held.stderr, /another driver is at work/);
});

test("kataster staffellauf answers after a merge, red base: exit 1 and the answers are not marked as applied", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "check-stock", {}]], commands: { test: "node scripts/check.mjs" }, files: { "scripts/check.mjs": 'import { existsSync } from "node:fs";\nif (existsSync("boom")) { console.error("boom"); process.exit(1); }\n' } });
  withOrigin(p);
  fakeGh(p, { createUrl: "https://github.example/shop/pull/1" });
  await launch(p, [builds(), () => ok(implemented({ result: "blocked", summary: "open", criteria: [], questions: [question()] }))]);
  // The pull request is merged and the default branch is broken since.
  sh(p.dir, "push", "-q", "origin", `${BRANCH}:main`);
  const other = join(p.scratch, "other");
  sh(p.scratch, "clone", "-q", join(p.scratch, "origin.git"), other);
  commit(other, "boom", "boom\n", "break main");
  sh(other, "push", "-q", "origin", "main");
  type(p, "Q-001", "ok");

  const r = run(p, ["answers"], { PATH: `${fakeOpencode(p.scratch)}${delimiter}${join(p.scratch, "fake-gh", "bin")}${delimiter}${process.env.PATH}` });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /The answers are not marked as applied/);
  const [q] = storeOf(p).questions;
  assert.deepEqual([q.appliedAt, q.continuedIn], [null, undefined]);
  assert.match(readDoc(p), /\*\*Answer:\*\* ok\n/, "what was typed is still there");
});
