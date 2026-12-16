import test from "node:test";
import { walk } from "./fixtures/orchestrator/killed.mjs";

// --------------------------------------------------------------------------
// T13: a SIGKILL after any write of the store, then `resume` – the run ends as if it had not been cut off (part 1 of 4)
// --------------------------------------------------------------------------
test("cut after every 4th write from write 1, one story with a fix round: resume gives the same phases, commits and merge", async () => {
  await walk(1, 4);
});
