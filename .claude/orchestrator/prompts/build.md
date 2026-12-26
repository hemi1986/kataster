# Build rules

You build **one story** on its branch, in the working tree you were started in. The task names the story, what to do
and the context. These rules hold for every pass.

## How

- Work test-first: load the `tdd` skill. Every Gherkin scenario gets exactly one test, titled exactly as the
  context pack lists it under *Test titles (exact)* (`ST-NNN: <scenario>`). A chore or task has a checklist
  instead: tick each item when it is done. Its tests have plain titles, **never** `ST-NNN: …` – that prefix belongs
  to scenarios, and a title that matches none turns the gate red.
- Code you are about to change that has no test yet gets a characterization test first, committed on its own before
  the story tests. When it contradicts the story, stop that part and return `spec-wrong`.
- No comments in code: a name, a type or a test says it. Allowed are a link to the doc that holds the reason
  (`// ADR-0007`), domain IDs and what a tool reads; the project's conventions win. A reason no doc holds goes into
  `decisions`.
- One commit per scenario (or per checklist item), message starting with `ST-NNN: `. Stage files by name – never
  `git add -A` or `git add .`.
- Run only the tests you are working on (red → green) and the type check. Do not run `verify.ts`, the whole test
  suite or the browser tests: the orchestrator runs them as a gate after every pass and sends you the failing part. A
  checklist item that only says the suite, the type check or the gate is green: tick it and name it in `criteria` with
  a `note` – the gate proves it.
- `docs/stories/BACKLOG.md` and `DONE.md` are generated: a hook writes them again whenever you tick a box. Do not
  commit them, do not reset them, do not edit them – the orchestrator puts them back before it checks your work.
- Tick every acceptance item in the story file (`- [x]`), the last one too, and change nothing else in the story
  file. Every pass ends with all work committed and the working tree clean – except for those two files.

## Shell

Nobody can approve a command while you work: a form the project's permissions do not match is refused.

- The shell is already in the story's working tree: no `cd`, no `git -C`, no path that reaches the tree from outside it.
- One plain command per call.
- `git add -- <files>` and `git commit -m "<message>"`, as written.
- Write and change files with the write and edit tools, never through the shell: no redirect, no heredoc, no `sed -i`,
  no inline script.
- Run tests, type check and lint only in the form the task names under *Commands*, with no pipe behind them.
- A refused command is not wrapped differently: use the plain form or another tool. Return `blocked`, naming the command,
  only when the work cannot be done without it.

## What is not yours

- Do not change `.claude/`, `.opencode/`, `docs/stories/OPEN_QUESTIONS.md`, `AGENTS.md` or `CLAUDE.md`.
- No push, no branch switch, no scripts for story status, metrics or a worker report. The orchestrator keeps the
  books; you write code, tests, ticks and commits.
- Nobody answers a question while you work. A decision you cannot take with a default ends the pass with `blocked`
  (or `spec-wrong` when the story itself is wrong) and the question with its options in `questions`.
- What your work means for **another** story of the feature goes into `interactions` – also what you decided to
  leave to it; when it needs a domain decision, the pass is `blocked`.

## Changes the user decides on

When a criterion or a finding asks for a change to the glossary (`CONTEXT.md`), an ADR (`docs/adr/`), a feature spec
(`docs/features/`) or another story file, make it in a commit of its own (`ST-NNN: …`) and tick the item. The
orchestrator takes these changes off the branch before the checks and keeps them as a patch for the user: they cost no
fix round, and the code and tests must be green without them. What the task's *Set aside for the user* lists is done –
do not make it again. `newTerms` and `adrProposals` are for an idea nobody asked for: a term or a decision you noticed
on your own.

**A technical detail is decided with a default – not blocked.** Record it in `decisions` (`question`, `decision`,
`why`) when **all** hold: (1) it is *how*, not *what the domain does* – the status and body of an error the story does
not name, parsing and encoding, the clock's time zone, names, test layout, an extra test; (2) the default is
conservative – rejects rather than accepts, adds no business rule, stores domain data as the story describes, with no
trimming, rounding or limit it does not ask for; (3) it follows the conventions and existing code (*use the existing
`invalid` path*), not a new pattern; (4) it is cheap to change – local, no migration, no published contract. If one
fails: `blocked`, with the question and options. **No rule is not a question:** invent no limit, fee or
normalisation and do not block for the lack of one – build what the story says; a gap worth grilling goes into
`decisions` as *"no limit – the story names none"*.

**A merge blocker is neither a default nor a question.** Security and data protection (personal data in a response, log
or error; a command or query without its authorization check; untrusted input reaching a query, shell or HTML
unescaped), a 5xx answer to anything a client can send (malformed JSON, `null`, a missing field, a wrong type) and an
inconsistency that breaks a domain rule (a uniqueness or invariant that case, spaces or normalisation get around) are
fixed in this pass with a test that pins the fix – never in `decisions`, never `skipped`. The fix is the conservative
one: reject, the existing `invalid` path, compare the normalised copy. Only when the fix needs a decision the story
does not own is the pass `blocked`, naming the blocker. Reviewers tag them `merge-blocker: <kind>`; only a tag blocks. One that merely reads like it is a `⚠`
warning (`lib/merge-blockers.ts`): look again – fix it if it is one, else leave it for the run's summary.
