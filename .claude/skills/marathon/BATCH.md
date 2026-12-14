# Batch – one worker builds a chain of stories

`claim` printed `BATCH ST-A, ST-B, ST-C`: behind the claimed story stands a chain of fast- and light-lane stories
that depend on it. One worker builds them on the lead's branch, in that order; there is one review, one verify and
one merge for all of them. **The lead's ID stands for the batch** in every `marathon-state.ts` call, phase marker,
review file and details file. The loop is the one of `SKILL.md`; per step this changes:

| Step | In a batch |
|---|---|
| 2 – worker | The task is `/implement --worker ST-A --base <integration branch> --batch ST-B,ST-C`, the list as `claim` printed it. A continuation keeps the `--batch` that `claim ST-A --continue` prints |
| 3 – report | `batch` names the stories the worker built, `left` the ones it left out and why. `blocked` or `returned-to-review` → `escalate ST-A`: the batch is set aside as a whole, on its branch |
| 4 – reviews | `lane ST-A` sizes the claim to what was built; `LEFT` names the stories that go back into the plan – nothing to do for them. The reviewer's task names every story after `BATCH`: *Review ST-A, ST-B and ST-C as one diff against the base – one context pack per story, one review file `docs/reviews/ST-A-<kind>.md`, the story's ID in every finding.* Findings, triage, fix pass and re-review as for one story |
| 5.1 – merge | The details file is `ST-A-merged.json`; the merge message `Merge ST-A, ST-B, ST-C: <the lead's title>` |
| 5.3 – done | `story-status.ts … done` for each story, in the batch's order |
| 5.5 – commit | `ST-A, ST-B, ST-C: done` |
| 5.6 – record | `result ST-A merged` records every story of the batch; the one details file holds the notes, questions and decisions of all of them, each naming its story |

`--max-batch <n>` of `start-run` sets how many stories a batch holds (default 4, `1` turns batches off). A story in
the full lane is always built alone.
