# Review (step 5 – domain lane only, scaled to the diff)

The fast lane has no review (`SKILL.md`, step 5). What follows is the domain lane.

Push the branch (`git push -u origin <branch>`) so a preview deployment exists, when the project
has one (`review.preview` in `.claude/project.json`: `vercel`, `netlify`, … – use the provider's MCP or CLI, or the
pull request's preview comment). Otherwise there is no preview and the reviewers work from the code.

Pick the lane from the **diff**, not from a size label:

**Light lane** – all of these hold: the diff is texts, layout, styles, links or docs; no command or route added or
changed; no input handling (no request handler, form action); no migration; no new dependency.
- Only `acceptance-tester` – task: story ID, base ref, the preview URL (if known), and: *also check the diff briefly
  against the engineering conventions (texts from the catalogs, the shared page frames, domain language) and list
  deviations as minors.* Writes `docs/reviews/ST-NNN-acceptance.md`.
- No `code-reviewer`, no extra code or security pass.

**Normal lane** – everything else. Start in **one** message:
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

Both reviewers report findings and never create stories. A finding is **fixed in this story** or, when it is a
real product or domain decision, an open question to the developer (step 6 of `SKILL.md`) – there is no follow-up ticket.

Say which lane you picked and why in one line.
