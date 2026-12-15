# Done, acceptance and merge (steps 7 and 8 – the user checkpoint)

**Chore or task:** tick the last checklist item, then
`node .claude/skills/implement/scripts/story-status.ts ST-NNN done` (it refuses while a checklist item is open).
Commit `ST-NNN: done`, push, open the pull request.

**Domain story:** the story is `done` in the pull request, so the user only merges. In the light lane the acceptance
is `check-scenarios.ts ST-NNN` (step 5) – go on with 2. In the full lane the **acceptance tester's verdict is the
acceptance**:
1. After the refactor, check the verdict in `docs/reviews/ST-NNN-acceptance.md`. `accepted` or `accepted with
   remarks` → continue. `not accepted` → fix the gaps in the story and run the `acceptance-tester` again with
   *Re-review – a fix pass ran on your findings*, until it accepts. Ask the user, the way *When the story is wrong*
   in `SKILL.md` describes, when the re-review marks a gap `still open`, when a second fix pass did not end in an
   acceptance, when a scenario can't be met as written or the preview shows a defect the tester couldn't see.
2. `node .claude/skills/implement/scripts/story-status.ts ST-NNN done` – refuses unless every scenario has its test
   (domain) or every checklist item is ticked (chore/task/tech task/spike) and all dependencies are done. Commit
   `ST-NNN: done`, push.
   - GitHub: the status change closes the linked issue.
   - Jira: `story-status.ts` prints the transition it could not make (MCP is agent-only). Run
     `jira_get_transitions` + `jira_transition_issue` on the printed key, then push the story body once
     (`/backlog push`).

**Every story – the pull request:**
3. Title `ST-NNN: <story title>`, body = the scenarios as a checklist (domain) or the task checklist (chore, task),
   links to the story and the review files (if any; when reviews stay local – `metrics` skill, *Local artifacts* –
   the verdict and the findings as text instead of a link), the acceptance verdict (full lane), the preview URL, the minors
   and questions that were noted instead of fixed (one line each), the open product or domain questions, and
   anything the user must approve (a conventions change). (No `gh` CLI, or it isn't
   authenticated: push and give the user the compare URL `git push` prints.)
4. Mark `merge start` once the pull request is open. **The user merges** – on the preview if they want to look
   first. When they say it is merged: back to the default branch, `git pull`, mark `merge end` (the waiting time is
   the gate; its entry is committed with the next story's `metrics: collect`).

## 8. Wrap-up
Summarize in a few lines: lane taken, scenarios implemented or task completed, review findings fixed/noted, open
questions handed to the developer, glossary/ADR changes. Then:
- Suggest `/improve-codebase-architecture` after the foundation stories, when a bounded context is complete, or about
  every 8–10 done stories.
- Name the next story (`node .claude/skills/implement/scripts/next-story.ts`) and tell the user to start it in a fresh
  session (`/new`, then `/implement`): every turn re-reads the whole session, so a second story in the same one costs
  several times the first.
