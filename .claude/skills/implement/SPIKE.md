# Spikes
A spike answers its **Question** within its **Timebox** – no test plan, no TDD for throwaway experiments.
- A UX or state-model spike is a prototype: load the `prototype` skill, keep the question and timebox in the story,
  and capture the verdict the same way (`PROTOTYPE.md`).
- Before starting, tell the user the timebox and what will be kept (skeleton code that becomes the application gets
  tests and passes verify).
- Tick each checklist item in the story file as it is answered; write results where the item says (an ADR's
  consequences, `OPEN_QUESTIONS.md`). A new decision → ADR with `status: proposed` (architect skill); the user accepts.
- Timebox exhausted → stop, document what is known, and ask the user how to continue.
- Review: `code-reviewer` only for code that is kept; `acceptance-tester` checks the checklist evidence.
