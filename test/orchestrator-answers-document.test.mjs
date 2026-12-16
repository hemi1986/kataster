import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { answers, docOf, lineOf, readDoc, type } from "./fixtures/orchestrator/answers.mjs";
import { finding, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { fakeGh, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: the document when nothing is applied, and what it and the terminal say
// --------------------------------------------------------------------------
const blocks = (...questions) => () => ok(implemented({ result: "blocked", summary: "A decision is open.", criteria: [], questions }), { session: "ses_b" });
const currency = question({ question: "Which currency?", kind: "product" });

test("nothing to apply: the document is written again, a lost question comes back and what was typed stays", async () => {
  const p = project();
  const r = await launch(p, [blocks(question(), currency)]);
  type(p, "Q-001", "ok");
  const doc = readDoc(p);
  writeFileSync(docOf(p), doc.slice(0, doc.indexOf("### Q-002 ")) + doc.slice(doc.indexOf("## Applied")));
  const a = await answers(p, r);
  assert.equal(a.applied.go, null);
  assert.match(readDoc(p), /### Q-002 /);
  assert.match(readDoc(p), /\*\*Answer:\*\* ok\n/);

  // A document with an answer to a question nobody asked is the user's to repair: it is left as it is.
  const mine = `${readFileSync(docOf(p), "utf8").replace("### Q-002 ", "### Q-007 ")}`;
  writeFileSync(docOf(p), mine);
  type(p, "Q-007", "what is this");
  const before = readDoc(p);
  await answers(p, r);
  assert.equal(readDoc(p), before);
});

test("a merged branch with nothing to continue prints the rows to paste into OPEN_QUESTIONS.md", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  withOrigin(p);
  fakeGh(p, { createUrl: "https://github.example/shop/pull/1" });
  const r = await launch(p, [builds(), () => ok(reviewed({ questions: [question()] }))]);
  sh(p.dir, "push", "-q", "origin", `${BRANCH}:main`);
  type(p, "Q-001", "Digits | only");
  const a = await answers(p, r);
  assert.match(lineOf(a, "Q-001"), /not recorded/);
  assert.ok(a.applied.lines.includes("| ST-001 | Which rounding? | 2026-12-15 | Digits \\| only |"), a.applied.lines.join("\n"));
});

test("accepting a finding says what happens once the pull request is merged", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]], limits: { maxFixRounds: 0 } });
  await launch(p, [builds(), () => ok(reviewed({ verdict: "fix", findings: [finding()] }))]);
  assert.match(readDoc(p), /Once the pull request is merged, the story is built again instead and told that the finding is accepted\./);
});
