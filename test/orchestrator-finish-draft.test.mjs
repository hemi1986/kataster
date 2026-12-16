import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeGh, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { builds, launch, project } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: a red final check makes a pull request that is ready a draft; green never changes the state
// --------------------------------------------------------------------------
const OPEN = "https://github.example/shop/pull/7";
const RED_AT_THE_END = `import { existsSync } from "node:fs";\nimport { basename } from "node:path";\nif (basename(process.cwd()) === "integration" && existsSync("src/helper.ts")) { console.error("final check: boom"); process.exit(1); }\n`;
const red = () => project({ commands: { test: "node scripts/check.mjs" }, files: { "scripts/check.mjs": RED_AT_THE_END } });
const verbs = (gh) => gh.calls().map((c) => c.args.slice(0, 2).join(" "));

test("a red final check and a pull request that is ready: it is edited and then made a draft", async () => {
  const p = red();
  withOrigin(p);
  const gh = fakeGh(p, { open: [{ url: OPEN, number: 7, isDraft: false }] });
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.finish.verify, "red");
  assert.equal(r.result.pr, OPEN);
  assert.deepEqual(verbs(gh), ["pr list", "pr edit", "pr ready"]);
  const ready = gh.calls()[2];
  assert.deepEqual(ready.args, ["pr", "ready", "7", "--undo"]);
  assert.equal(ready.prompt, "1");
});

test("a red final check and a pull request that is a draft already: no pr ready", async () => {
  const p = red();
  withOrigin(p);
  const gh = fakeGh(p, { open: [{ url: OPEN, number: 7, isDraft: true }] });
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "finished");
  assert.deepEqual(verbs(gh), ["pr list", "pr edit"]);
});

test("a green final check and a draft: the draft stays one – leaving it is the user's call", async () => {
  const p = project();
  withOrigin(p);
  const gh = fakeGh(p, { open: [{ url: OPEN, number: 7, isDraft: true }] });
  const r = await launch(p, [builds()]);
  assert.equal(r.result.finish.verify, "green");
  assert.deepEqual(verbs(gh), ["pr list", "pr edit"]);
});

test("gh pr ready --undo that fails is finish-failed like the other gh calls", async () => {
  const p = red();
  withOrigin(p);
  fakeGh(p, { open: [{ url: OPEN, number: 7, isDraft: false }], failReady: true });
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "finish-failed");
  assert.match(r.result.stop.detail, /gh pr ready 7 --undo failed \(exit 1\)/);
});
