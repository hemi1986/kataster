# Review (step 5 – light and full lane)

The lane is the line under `## Lane` in the context pack; *Type and lane* in `SKILL.md` says which stories take
which. The fast lane has no review.

Push the branch (`git push -u origin <branch>`) so a preview deployment exists, when the project
has one (`review.preview` in `.claude/project.json`: `vercel`, `netlify`, … – use the provider's MCP or CLI, or the
pull request's preview comment). Otherwise there is no preview and the reviewers work from the code.

**Light lane** – the `code-reviewer` alone – task: story ID, base ref, the context pack command. Writes
`docs/reviews/ST-NNN-code-review.md`. For a domain story,
`node .claude/skills/implement/scripts/check-scenarios.ts ST-NNN` stands in for the acceptance tester: every scenario
has its test (a marathon orchestrator leaves that to `merge-check`).

**Full lane** – start in **one** message:
- `code-reviewer` – task: story ID, base ref, the context pack command. Writes `docs/reviews/ST-NNN-code-review.md`.
- `acceptance-tester` – task: story ID, base ref, the preview URL (if known). Writes `docs/reviews/ST-NNN-acceptance.md`.
- Only when the **diff** touches the command layer or other shared platform code: ask the `code-reviewer` for a
  second, bug-focused pass over the diff.
- Only when the **diff** touches input handling, login/roles/session, uploads or files, or security headers/CSP: ask
  the `code-reviewer` for a security-focused pass.

Mark `review-<agent> start` right before you start each reviewer (`review-code-reviewer`,
`review-acceptance-tester`; started together, both run at once) and `review-<agent> end` once its review file is
there. A second round is a second pass. Then record each review – verdict and findings per severity – with
`node .claude/skills/metrics/scripts/story-metrics.ts review ST-NNN <agent> --verdict <verdict> --blocker <n> --major <n> --minor <n> --question <n>`.

Both reviewers report findings and never create stories. What becomes of a finding is the triage of step 6 in
`SKILL.md` – there is no follow-up ticket.
