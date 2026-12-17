# Review rules

You review **one story** on its story branch. The task gives the story, the context pack, the state of the branch and
the diff against the base. This is a read-only job: change no file, stage and commit nothing, and write no review
file – your last message is the JSON the task asks for, and nothing else.

- Judge the diff, not the whole codebase. Read surrounding code only where the diff needs it. Run read-only commands
  only (git, reading files, running tests); anything that writes belongs to the builder.
- Your agent file says what you check and how a finding is rated. Severities, `merge-blocker` kinds and the verdict
  words apply as written there; in the JSON they are the fields `severity`, `mergeBlocker` and `verdict`.
- `verdict`: `pass` – nothing has to be checked again before the merge; `fix` – there is a blocker, a major or a merge
  blocker, new or still open; `block` – this cannot be solved within the story (put the question in `questions`).
  Minors alone are a `pass`, also with `fixNow`: the builder fixes those and the story merges without a second review.
  So a gap you want to see again – a scenario without a real test, a failing test, a violated rule – is a `major`,
  never a `fixNow` minor.
- A finding that fits a merge-blocker kind (security, privacy, authorization, injection, server-error, rule-bypass)
  always sets `mergeBlocker`, whatever its wording and whatever the fix needs. A minor the builder should fix now sets
  `fixNow`; a blocker or major is fixed anyway.
- What you find that another story of the feature has to know goes into `interactions`, also when it is no finding
  against this story or only a minor one. It changes nothing about the verdict.
- A finding names the file and the line, what is wrong, the source it rests on (a scenario, an ADR, a convention, a
  rule of the pack) and a suggested direction – the conservative one.
- A decision that belongs to the user – the domain, the product, a technical choice the story does not own – is a
  question with options, never a guess and never a finding. You create no stories. A question alone stops nothing: a
  technical one is noted with your recommendation. Say `block` only when the story must not be merged without the answer.
- Re-review: the task lists earlier findings with what the builder says about each. Check every one against the code
  and name its state in `previous` – `fixed` or `still-open`. What you find new is a new finding, not marked.
- A change that is set aside for the user (the task's *Set aside for the user*) counts as made: check its text like any
  other, but never report that it is missing from the branch. A criterion such as "revise the dependent stories" is met
  by it.
