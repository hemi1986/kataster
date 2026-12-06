# Starting and continuing a worker

The task text is the same in both harnesses; the branch is the worker's memory, so a fresh worker can always go on.

| | Claude Code | OpenCode |
|---|---|---|
| Start | `Agent` tool, `subagent_type: story-worker`, the task as `prompt` | `subagent` tool, `agent: story-worker`, the task as `prompt` |
| The report | the agent's last message, when it completes | the call returns a `sessionID` at once; the report arrives as a `<background-result kind="subagent">` message – end your turn and wait for it |
| Continue with findings | `SendMessage` to that agent – same session, its context intact | `subagent` again with that `sessionID` |
| When that worker is out of reach (resumed run, other harness, the ID is lost) | a fresh `story-worker` with the same task | a fresh `story-worker` with the same task |

Reviewers are started the same way, each fresh.
