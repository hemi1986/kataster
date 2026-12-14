---
description: Engineering workflow – implements one story from docs/stories/ on its own branch, verifies, reviews in the lane the story's `type` and `risk` give it, refactors and hands the pull request to the user; `--prototype` settles an open UI question first; `--worker ST-NNN --base <branch>` builds one given story for an orchestrator up to a green verify and returns a report instead of asking.
---

Load the `implement` skill with the `skill` tool and follow it exactly. Do not restate it.

When the arguments contain `--worker`, this session is a worker: `WORKER.md` of the skill (`.claude/skills/implement/`, read it after the skill) applies, with
`--worker <ST-ID>`, `--base <branch>` and `--batch <ST-IDs>` (then `BATCH.md` too) taken from the arguments unchanged. A worker runs in this one session – it
starts no subagent (no reviewer either, even though this harness could start one), asks no question and ends with
the JSON report as its last message. An orchestrator starts it as the `story-worker` agent, whose permissions enforce
the same.

Arguments: $ARGUMENTS
