// Shared by the T09d run tests: two stories of one feature, a builder and a reviewer for the fake harness.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { commit, implemented, ok, reviewed } from "./fake-harness.mjs";

export const x = (story, effect) => ({ story, effect });
export const FOUND = "## Found by other stories of the feature";
export const feature = "checkout";
// Medium risk: the light lane, the code reviewer only.
export const stories = () => [["ST-001", "place-order", { feature, risk: "medium" }], ["ST-002", "pay-order", { feature, risk: "medium" }]];

export const builder = (id, slug, over = {}, seen = {}) => (request) => {
  seen[`${id}:build`] = request.prompt;
  commit(request.cwd, `src/${slug}.ts`, "export {};\n", `${id}: ${slug}`);
  const file = join(request.cwd, `docs/stories/${id}-${slug}.md`);
  commit(request.cwd, `docs/stories/${id}-${slug}.md`, readFileSync(file, "utf8").replaceAll("- [ ]", "- [x]"), `${id}: tick the criteria`);
  return ok(implemented({
    criteria: [{ criterion: "The helper is extracted", kind: "file", ref: `src/${slug}.ts` }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }],
    ...over,
  }), { session: `ses_${id}` });
};
export const reviewer = (id, out, seen = {}) => (request) => {
  seen[`${id}:review`] = request.prompt;
  return ok(reviewed(out));
};
