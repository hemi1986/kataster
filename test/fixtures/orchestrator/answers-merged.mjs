/** A run whose pull request can be merged: ST-001 is done, ST-002 is blocked, the integration branch is on origin. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { commit, implemented, ok, question } from "./fake-harness.mjs";
import { fakeGh, withOrigin } from "./remote.mjs";
import { builds, launch, project } from "./project.mjs";

export const STORIES = [["ST-001", "extract-helper", {}], ["ST-002", "check-stock", {}]];
export const URL = "https://github.example/shop/pull/12";
export const asks = () => () => ok(implemented({ result: "blocked", summary: "A decision is open.", criteria: [], questions: [question()] }), { session: "ses_b" });

/** The builder of ST-002: it starts afresh, so its worktree has none of the blocked pass. */
export const buildsSecond = (check = () => {}) => (request) => {
  check(request);
  commit(request.cwd, "src/stock.ts", "export const stock = 1;\n", "ST-002: check stock");
  const file = "docs/stories/ST-002-check-stock.md";
  commit(request.cwd, file, readFileSync(join(request.cwd, file), "utf8").replaceAll("- [ ]", "- [x]"), "ST-002: tick the criteria");
  return ok(implemented({ criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/stock.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }] }), { session: "ses_2" });
};

/** A run that merged ST-001 and left ST-002 blocked, its integration branch on origin with a pull request. */
export async function blockedRun() {
  const p = project({ stories: STORIES });
  const bare = withOrigin(p);
  const gh = fakeGh(p, { createUrl: URL });
  const r = await launch(p, [builds(), asks()]);
  assert.equal(r.state.stories["ST-002"].blocked?.kind, "question");
  assert.equal(r.state.pr, URL);
  return { p, bare, gh, r };
}
