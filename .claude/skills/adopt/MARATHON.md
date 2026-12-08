# Adopt marathon

This session is the **orchestrator**: it drafts nothing itself. One planned slice at a time it starts the analysts,
then a drafter, takes up the drafter's questions, commits and goes on. The user is not there: what Phase 4 would ask
them becomes a question in one document, which they answer later with `/adopt answers`.

A slice of this run is **drafted**, not adopted: Phases 4 to 7 of `SKILL.md`, `repo-map.ts --adopt…` included, wait for
the answers. The run writes documentation only – no production code, no tests, no checks, no stories. It writes
`as-is` or `unresolved`, never `target`; `docs/domain/context-map.md` stays untouched; a slice is one concept or
domain plus at most one shared library. It pushes nothing and opens no pull request.

Preconditions 1 and 2 of `SKILL.md` apply. Your context has to last for every slice: the repository, the evidence
files, the report file, the drafted documents and the questions are for the agents and the scripts. You read what a
script prints and the drafter's summary.

**The scripts** (`.claude/skills/adopt/scripts/`) hold the run. Run each call as its own command and follow what it
prints: `NEXT`, `THEN` and `STOP` lines are the next step. Exit code: `0` done · `1` refused – the message names what
to fix · `2` wrong call · `3` the run has to stop → *End*. The state and the questions change through the scripts only.
Commits are your own `git` commands; a chain a script prints is run one command at a time.

`start-run` and `resume` make this session the run's orchestrator; a session another one replaced is refused and
blocked on its tool calls – stop there. While the run runs, nothing is scheduled for later.

`--marathon resume` → `RESUME.md`. Otherwise → *Setup*.

## Setup

1. The working tree is clean, the default branch (`repo.defaultBranch` in `.claude/project.json`) is checked out and
   up to date (`git pull`). Anything else: tell the user and stop.
2. Start the run; the options of the invocation go along unchanged:

   ```bash
   node .claude/skills/adopt/scripts/adopt-state.ts start-run [--base <branch>] [--max-slices <n>] [--max-questions <n>] [--max-failures <n>]
   ```

   It cuts `adopt/<date>` and puts the checkout on it. Refused → tell the user what it printed and stop. A waiting run
   that nobody will answer ends with `adopt-state.ts finish --reason "<why>"` – only when the user says so; nothing is
   deleted.
3. `node .claude/skills/adopt/scripts/repo-map.ts`, then commit what `git status` lists as `adopt: repository map`.
4. `node .claude/skills/adopt/scripts/adopt-state.ts plan` – the order (`PLAN`) and what is left out (`LEFT`).
5. Tell the user in a few lines what runs (branch, limits, planned slices) and start the loop without waiting.

## The loop – one slice per round

### 1. Claim

```bash
node .claude/skills/adopt/scripts/adopt-state.ts claim <slug>      # the slug of the last NEXT line
```

It prints the `SCOPE` file and one `LENS` line per analyst, with the file for its report.

### 2. Evidence

Start one `repo-analyst` per `LENS` line, all in one message. Each task names:

- its lens and what it looks for, copied from Phase 2 of `SKILL.md` (`structure`, `language` and `architecture` are
  the three rows of its table; five lenses are the simple repository)
- the `SCOPE` file – the slice's files by layer; the analyst stays inside them
- `docs/architecture/repo-map.md`
- its report file from the `LENS` line – it then answers with one line

How each harness starts an agent and where its last message arrives: `.claude/skills/marathon/HARNESS.md` (the same
way, with `repo-analyst` and `slice-drafter`; read it once per run).

When all have answered: `node .claude/skills/adopt/scripts/adopt-state.ts evidence <slug>`. A report it misses: start
that analyst once more; still missing → *A slice that failed*.

### 3. Draft

Start a **fresh** `slice-drafter` with the task `Draft slice <slug>.` – one per slice: a new drafter supersedes the one
before it. Wait for its last message, one JSON block (`"report": "adopt-drafter"`). Read that block; the file it names
stays unread.

### 4. Take it up

| The drafter's last message | What you do |
|---|---|
| `"result": "drafted"` | `node .claude/skills/adopt/scripts/adopt-questions.ts merge <slug>` |
| `"result": "blocked"` | *A slice that failed*, with its `reason` |
| anything else | `adopt-questions.ts merge <slug>` – it takes up what was handed in, or refuses |

The merge says what comes next: commit as `adopt <slug>: draft`, then
`node .claude/skills/adopt/scripts/adopt-state.ts slice <slug> drafted`. A merge refused over the draft gate, a blocked
report or a missing report → *A slice that failed*; any other refusal is fixed and the call repeated.

`NEXT` names the next slice → step 1. `STOP` → *End*.

### A slice that failed

The run branch goes back to the slice's start commit and the draft is **parked** on a branch of its own, where the
user can look at it. A refused merge prints these commands; when `git status` lists changes:

```bash
git switch -c adopt/<run>-failed-<slug>
git add -A
git commit -m "adopt <slug>: failed draft"
git switch adopt/<run>
```

Then, with changes or without:
`node .claude/skills/adopt/scripts/adopt-state.ts slice <slug> failed --reason "<why>"`, and follow `NEXT` or `STOP`.

## End

On `STOP`, exit 3, or when the user ends the run. A claimed slice is finished first; when the user ends the run in the
middle of one: `adopt-state.ts release <slug>` while nothing is written, otherwise *A slice that failed*.

1. `node .claude/skills/adopt/scripts/adopt-questions.ts render`; when it says `WRITTEN`, commit as `adopt: questions`.
2. `node .claude/skills/adopt/scripts/adopt-state.ts finish` (when the user ended it: `--reason "<why>"`). The run now
   waits for the answers.
3. `node .claude/skills/adopt/scripts/adopt-state.ts summary`, and tell the user from it: what was drafted, what failed
   (with each parked branch and the command that deletes it), what is left and why, why drafting ended, the questions
   document and the first five questions to answer. Their next step: answer in the document, then `/adopt answers` on
   the run branch. The checkout stays there.
