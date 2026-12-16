import assert from "node:assert/strict";
import { test } from "node:test";
import { runStateErrors } from "../.claude/orchestrator/store.ts";
import { answers, type } from "./fixtures/orchestrator/answers.mjs";
import { CRITERIA, integrationMoves, resolves } from "./fixtures/orchestrator/conflict.mjs";
import { commit, failure, finding, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, project } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: what the user decided is in every full prompt, and what they accepted is not raised again
// --------------------------------------------------------------------------
const STORY = [["ST-001", "extract-helper", { risk: "medium" }]];
const asks = () => ok(implemented({ result: "blocked", summary: "A decision is open.", criteria: [], questions: [question()] }), { session: "ses_b" });
const DECIDED = /## Decided by the user\n\n- Which rounding\? → Round down\n\nThese decisions are made and stand above the story text/;

test("an answered builder question is in the review prompt, without its ID", async () => {
  const p = project({ stories: STORY });
  const r = await launch(p, [asks]);
  type(p, "Q-001", "B");
  let prompt = "";
  const a = await answers(p, r, [
    (request) => {
      assert.doesNotMatch(request.prompt, /## Decided by the user/, "the order names it under Answers already");
      return builds()(request);
    },
    (request) => {
      prompt = request.prompt;
      return ok(reviewed());
    },
  ]);
  assert.equal(a.state.stories["ST-001"].phase, "done", a.state.stories["ST-001"].blocked?.detail);
  assert.match(prompt, DECIDED);
  assert.match(prompt, /A merge blocker is always reported\./);
});

test("the answer to a review-block question is in the re-review prompt", async () => {
  const p = project({ stories: STORY });
  const r = await launch(p, [builds(), () => ok(reviewed({ verdict: "block", summary: "Cannot be solved.", findings: [finding()], questions: [question({ kind: "technical" })] }))]);
  type(p, "Q-001", "B");
  let prompt = "";
  const a = await answers(p, r, [
    (request) => {
      commit(request.cwd, "src/more.ts", "export const more = 1;\n", "ST-001: fix");
      return ok(implemented({ resolved: [{ id: "CR-1", action: "fixed", note: "done" }], criteria: CRITERIA }), { session: "ses_b" });
    },
    (request) => {
      prompt = request.prompt;
      return ok(reviewed({ previous: [{ id: "CR-1", state: "fixed" }] }));
    },
  ]);
  assert.equal(a.state.stories["ST-001"].phase, "done", a.state.stories["ST-001"].blocked?.detail);
  assert.match(prompt, DECIDED);
});

test("after red gates and a lost session, the full prompt of the builder holds the answer", async () => {
  const p = project({ check: true });
  const r = await launch(p, [asks]);
  type(p, "Q-001", "B");
  let prompt = "";
  const a = await answers(p, r, [
    builds(),
    (request) => {
      assert.doesNotMatch(request.prompt, /## Decided by the user/, "the same session knows");
      return failure("session-not-found", "gone");
    },
    (request) => {
      prompt = request.prompt;
      commit(request.cwd, "ok.txt", "ok\n", "ST-001: fix the check");
      return ok(implemented({ criteria: CRITERIA }), { session: "ses_c" });
    },
  ]);
  assert.equal(a.state.stories["ST-001"].phase, "done", a.state.stories["ST-001"].blocked?.detail);
  assert.match(prompt, /## What the checks found/);
  assert.match(prompt, DECIDED);
});

test("an accepted finding is not an earlier finding of the review after a conflict round", async () => {
  const p = project({ stories: STORY, limits: { maxFixRounds: 0 } });
  const r = await launch(p, [builds(), () => ok(reviewed({ verdict: "fix", findings: [finding()] }))]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "fix-rounds");
  integrationMoves(p, [["src/helper.ts", "export const helper = () => 2;\n"]]);
  type(p, "Q-001", "B");
  const second = await answers(p, r);
  assert.equal(second.state.stories["ST-001"].blocked?.kind, "fix-rounds", "the conflict round is over the limit");
  assert.deepEqual(second.state.stories["ST-001"].accepted, ["CR-1"]);

  type(p, "Q-002", "A");
  let prompt = "";
  const a = await answers(p, second, [
    resolves({ files: ["src/helper.ts"] }),
    (request) => {
      prompt = request.prompt;
      return ok(reviewed());
    },
  ]);
  assert.doesNotMatch(prompt, /## Earlier findings/);
  assert.match(prompt, /## Decided by the user\n\n- CR-1 \(src\/helper\.ts:3\): The name says nothing\. → Accept the finding and note it\n/);
  assert.equal(a.state.stories["ST-001"].phase, "done", a.state.stories["ST-001"].blocked?.detail);
});

test("accepted is a list of finding IDs in the state; a state without it is whole", async () => {
  const p = project();
  const r = await launch(p, [asks]);
  const state = r.store.read();
  assert.deepEqual(runStateErrors(state), []);
  state.stories["ST-001"].accepted = "CR-1";
  assert.match(runStateErrors(state).join("\n"), /stories\.ST-001\.accepted/);
});
