// A stand-in for `gh` (the program of `finish.ts`): it records every call and answers from a state file.
//   FAKE_GH_DIR/state.json   { open: [{ url, number, isDraft }], createUrl, failList, failCreate, failEdit, failReady, viewState, failView }
//   FAKE_GH_DIR/calls.jsonl  { args, cwd, prompt, body } per call – `body` is the file `--body-file` names, as it was read
import { appendFileSync, readFileSync } from "node:fs";

const dir = process.env.FAKE_GH_DIR;
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(`${dir}/state.json`, "utf8"));
const at = args.indexOf("--body-file");
appendFileSync(`${dir}/calls.jsonl`, `${JSON.stringify({ args, cwd: process.cwd(), prompt: process.env.GH_PROMPT_DISABLED ?? null, body: at >= 0 ? readFileSync(args[at + 1], "utf8") : null })}\n`);

const [group, verb] = args;
const fail = (what) => {
  console.error(`gh: ${what} failed (the stand-in was told to)`);
  process.exit(1);
};
if (group === "pr" && verb === "list") {
  if (state.failList) fail("pr list");
  // `--json url,number,isDraft`: a pull request without `isDraft` in the state is a ready one.
  console.log(JSON.stringify((state.open ?? []).map((p) => ({ isDraft: false, ...p }))));
} else if (group === "pr" && verb === "view") {
  if (state.failView) fail("pr view");
  console.log(JSON.stringify({ state: state.viewState ?? "OPEN" }));
} else if (group === "pr" && verb === "create") {
  if (state.failCreate) fail("pr create");
  console.error("Creating pull request for the branch into main");
  console.log(state.createUrl ?? "https://github.example/shop/pull/12");
} else if (group === "pr" && verb === "edit") {
  if (state.failEdit) fail("pr edit");
  console.log((state.open ?? [])[0]?.url ?? "");
} else if (group === "pr" && verb === "ready") {
  // Only `--undo` (back to a draft) is known: marking a draft ready is the user's call, never a run's.
  if (!args.includes("--undo")) {
    console.error("the stand-in knows only gh pr ready --undo");
    process.exit(97);
  }
  if (state.failReady) fail("pr ready --undo");
  console.log(`Pull request #${args[2]} is converted to draft`);
} else {
  console.error(`the stand-in knows no such call: gh ${args.join(" ")}`);
  process.exit(97);
}
