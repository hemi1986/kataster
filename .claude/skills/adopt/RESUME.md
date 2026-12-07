# Resume an adopt marathon

A drafting run that was cut off – a closed session, a crash, the other harness – goes on from its state. Read
`MARATHON.md` first: its rules and steps hold. Then, while no analyst or drafter that this session started is still at
work (the call supersedes the drafter):

```bash
node .claude/skills/adopt/scripts/adopt-state.ts resume
```

It makes this session the orchestrator. Refused because the checkout is on another branch → `git switch` to the run
branch it names and resume again. Per line it prints:

| Line | What you do |
|---|---|
| `SUPERSEDED` | nothing – that session is blocked from here on |
| `CHECKOUT` with uncommitted paths | the lines below say what they are; with no slice claimed they are the repository map of the setup or the questions document of the end: commit them |
| `RELEASED` | nothing was written, the slice is back in the plan – follow the `NEXT` or `STOP` below it |
| `EVIDENCE` | step 2 for the `LENS` lines it prints (the missing reports only), then follow `NEXT` |
| `CONTINUE` | step 3: a fresh `slice-drafter` with the same task – it is shown what the tree holds already |
| `REPORT` | the drafter handed in and nobody took it up: no new drafter – follow `NEXT` and `THEN` (the merge, or for a blocked report the parking) |
| `COMMIT` | commit as the line says when something is uncommitted, then follow `NEXT` |
| `PARK` | the draft was being given up: run the commands of the line when it has any, then record the slice as failed as `THEN` or `NEXT` says – a better reason than the printed one, when you know it, goes into `--reason` |
| `NEXT` | what it names: step 1, or the setup from the repository map on |
| `STOP` | *End* |
| `RUN` that ends in `waiting` | drafting is over: give the user the summary (*End*, sub-step 3) |
| `RUN` that ends in `running`, with `/adopt answers goes on` | not a drafting run: `/adopt answers` takes it up |
| `RUN` that ends in `finished` | tell the user what the lines say |
