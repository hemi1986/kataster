# Resume

A run that was cut off – a closed session, a crash, the other harness – goes on from its state:

```bash
node .claude/skills/marathon/scripts/marathon-state.ts resume
```

A claim without a running worker is **orphaned**. A worker is running only when this very session started it and
still waits for its report – then pass `--running ST-NNN`. `resume` makes this session the orchestrator: the session
that ran the run before and the worker of every continued claim are superseded (`SUPERSEDED` lines) and can do
nothing any more, even when they still run in the background. Per line:

| Line | What you do |
|---|---|
| `CHECKOUT` with uncommitted paths on a story branch | a pass was cut off mid-work: commit them there as `ST-NNN: wip pass cut off` |
| `CHECKOUT` with uncommitted paths on the integration branch | step 5 of `SKILL.md` was cut off: go on with it |
| `REPORT ST-NNN` | the pass ended and handed in its report, but nobody read it: read the file it names and go on with step 3 of `SKILL.md` – no new pass |
| `CONTINUE ST-NNN` | step 2 of `SKILL.md` with a fresh `story-worker` and the task plus *Continuation – an earlier pass was cut off*; the pass is counted already, as a pass after a cut-off – not as a failure |
| `SUPERSEDED …` | nothing – that session is blocked from here on |
| `MERGE ST-NNN` | step 5 of `SKILL.md` |
| `RELEASED ST-NNN` | nothing – the story is back in the plan |
| `NEXT` / `STOP` | step 1 of `SKILL.md` / `END.md` |
| finished, no pull request | `END.md` from sub-step 2 |

In OpenCode a session outlives its terminal: the background service keeps running it. You do not have to find out
whether an earlier worker is alive – once you resumed, it is superseded and the guard blocks its next tool call.
