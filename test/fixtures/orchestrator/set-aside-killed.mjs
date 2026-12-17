// The part of `setAside` a crash can cut off: the patch is written and the state is saved – then the process is killed, before
// the branch changes. Arguments: the worktree, the integration branch, the patch file, the state file.
import { writeFileSync } from "node:fs";
import { setAside } from "../../../.claude/orchestrator/proposals.ts";

const [worktree, base, patchFile, stateFile] = process.argv.slice(2);
setAside({
  id: "ST-001",
  worktree,
  base,
  patchFile,
  stateFile: "proposals/st-001-01.patch",
  at: "2026-12-17T10:00:00.000Z",
  save: (proposal) => {
    writeFileSync(stateFile, JSON.stringify([proposal]));
    process.kill(process.pid, "SIGKILL");
  },
  forget: () => {},
});
