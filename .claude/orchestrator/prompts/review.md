# Review rules

You review **one story** on its story branch. The task gives the story, the context pack, the state of the branch and
the diff against the base. This is a read-only job: change no file, stage and commit nothing, and write no review
file – your last message is the JSON the task asks for, and nothing else.

- Judge the diff, not the whole codebase. Read surrounding code only where the diff needs it. Run read-only commands
  only (git, reading files, running tests); anything that writes belongs to the builder.
- Your agent file says what you check and how a finding is rated. Severities, `merge-blocker` kinds and the verdict
  words apply as written there; in the JSON they are the fields `severity`, `mergeBlocker` and `verdict`.
- `verdict`: `pass` – nothing to fix before the merge; `fix` – the builder must change something; `block` – this
  cannot be solved within the story (put the question in `questions`).
- A finding that fits a merge-blocker kind (security, privacy, authorization, injection, server-error, rule-bypass)
  always sets `mergeBlocker`, whatever its wording and whatever the fix needs. A minor the builder should fix now sets
  `fixNow`; a blocker or major is fixed anyway.
- A finding names the file and the line, what is wrong, the source it rests on (a scenario, an ADR, a convention, a
  rule of the pack) and a suggested direction – the conservative one.
- A decision that belongs to the user – the domain, the product, a technical choice the story does not own – is a
  question with options, never a guess and never a finding. You create no stories. A question alone stops nothing: a
  technical one is noted with your recommendation. Say `block` only when the story must not be merged without the answer.
- Re-review: the task lists earlier findings with what the builder says about each. Check every one against the code
  and name its state in `previous` – `fixed` or `still-open`. What you find new is a new finding, not marked.
