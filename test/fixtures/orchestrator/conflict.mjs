/**
 * What the tests of the conflict round share: the integration branch that moves while a story is under way (in a serial
 * run it never does by itself – a fake step does it, the way a second story would), and a builder that finishes the merge.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openStore } from "../../../.claude/orchestrator/store.ts";
import { commit, implemented, ok } from "./fake-harness.mjs";
import { RUN, sh } from "./project.mjs";

/** The two files a story changes in two commits – a rebase stops at the first, a merge names both. */
export const TWO_FILES = [["src/shared.ts", "export const shared = 'story';\n"], ["src/order.ts", "export const order = 'story';\n"]];

/** The criteria every `builds()` story names. */
export const CRITERIA = [
  { criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" },
  { criterion: "The notes are updated", kind: "note", ref: "the story has no notes to update" },
];

/** Commits to the integration branch, as if another story had been merged meanwhile. */
export function integrationMoves(p, files = [["src/shared.ts", "export const shared = 'integration';\n"], ["src/order.ts", "export const order = 'integration';\n"]], message = "integration moves on") {
  const where = openStore(p.dir, RUN).read().integrationWorktree;
  for (const [path, content] of files) commit(where, path, content, `${message}: ${path}`);
}

/**
 * A builder for the order `conflict`: it writes the files so that both sides survive, stages them by name and finishes
 * the merge with `git commit --no-edit`. `also` are files it adds to the merge commit; `finish: false` leaves the merge
 * standing (a builder that forgot the commit);
 * `then` runs after the commit (a second story that moves the integration branch again).
 */
/** A builder that only finishes a merge whose files are staged. */
export const finishesMerge = (session = "ses_b") => (request) => {
  sh(request.cwd, "commit", "--no-edit", "-q");
  return ok(implemented({ criteria: CRITERIA }), { session });
};

export const resolves = ({ files = TWO_FILES.map(([path]) => path), also = [], finish = true, then = null, session = "ses_b", over = {} } = {}) => (request, call) => {
  for (const path of files) {
    mkdirSync(dirname(join(request.cwd, path)), { recursive: true });
    writeFileSync(join(request.cwd, path), `export const ${path.includes("order") ? "order" : "shared"} = 'both';\n`);
  }
  for (const [path, content] of also) {
    mkdirSync(dirname(join(request.cwd, path)), { recursive: true });
    writeFileSync(join(request.cwd, path), content);
  }
  sh(request.cwd, "add", "--", ...files, ...also.map(([path]) => path));
  if (finish) sh(request.cwd, "commit", "--no-edit", "-q");
  then?.(request, call);
  return ok(implemented({ criteria: CRITERIA, ...over }), { session });
};
