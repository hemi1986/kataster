# Applying the answers of an adopt marathon

The user answered some or all of the run's questions document and is here now. Apply the answers, have the drafts that
stood on a changed one revised, ask what the document could not settle, and finish every slice with no question left.
Each pass takes up what is still open.

Preconditions 1 and 3 of `SKILL.md` apply; load the `grilling`, `domain-model` and `architect` skills. No production
code changes, `docs/domain/context-map.md` stays untouched, and this flow writes no stories.

**The scripts** (`.claude/skills/adopt/scripts/`) hold the run. Run each call as its own command and follow what it
prints: `NEXT` and `THEN` are the next steps, a refusal names what to fix. State and store change through the scripts
only; in the document you write after `**Answer:**` and nowhere else. Commits are your own `git` commands, a printed
chain one command at a time. A session that another one replaced is refused and blocked – stop there.

## 1. Take the run over

`node .claude/skills/adopt/scripts/adopt-state.ts status` names the run and its branch.

- Another branch is checked out → `git switch` to the run branch.
- A `finished` run whose `NEXT` is the push → step 7, sub-step 4.
- `git status` lists more than the questions document and work of an earlier pass → ask the user about it first: your
  commits take everything.

```bash
node .claude/skills/adopt/scripts/adopt-state.ts answers-start
```

Refused because the run is still drafting → `/adopt --marathon resume`.

## 2. Record

```bash
node .claude/skills/adopt/scripts/adopt-questions.ts sync
```

Tell the user briefly what is answered, `TALK` or `OPEN`, and each `WARNING`; where it cannot read an answer, ask what
they meant. Then follow `NEXT`: apply (step 3), or `revise-next` (step 4), after its own commit when it asks for one.
Refused over a revision under way → step 4, then `sync` again.

## 3. Apply

In the printed order, one batch at a time: answers named `together` are one batch, every other is alone.

1. `node .claude/skills/adopt/scripts/adopt-questions.ts show Q-NNN` for each question of the batch.
2. Make the files say what the answer says, as Phase 4 of `SKILL.md` does – glossary, `events.yaml`, the package or
   slice document, data model, conventions, as-is map, ADR:
   - `Hotspot` → `status: resolved` with a `resolution`. An answer that says "still unclear" leaves it open.
   - `Term` → its `[OPEN]` goes. `ADR` → `status: accepted` or `rejected`; the file stays.
   - Accepting the recommendation changes only that mark. Another answer also changes what its `→` line names; a
     renamed ID or term is renamed wherever `events.yaml` and the glossary use it.
   - An aggregate gets the status the answer says. `target` only when the user chose it – `applied` takes it only
     on a `boundary` question, for an aggregate under *Depends on it* or a new one (write the status). For any other
     aggregate the status stays, and you tell the user.
3. `node .claude/skills/adopt/scripts/adopt-questions.ts applied Q-NNN [Q-NNN …]`. Add `--also AGG-…,term:<word>` (one
   answer only) when a meaning moved without a rename: a reworded definition, a changed invariant.
4. Commit as `NEXT` says, then go on with `THEN`.

Two kinds of answer wait for the live round instead:

- **A free answer that needs a follow-up question.** Skip it: no edit, no `applied`. It stays in the apply list and
  shows in `frontier`; when only such answers are left in the list, go on with `revise-next`.
- **Answers that contradict each other.** Replace the one not yet applied with `talk: <what they wrote> – contradicts
  Q-NNN`, then `sync`.

## 4. Revise

```bash
node .claude/skills/adopt/scripts/adopt-questions.ts revise-next
```

`NONE` → step 5. `REVISE <slug>` → start a **fresh** `slice-drafter` with the task `Draft slice <slug> --revise.` (as a
worker in `.claude/skills/marathon/HARNESS.md`) and change nothing while it works. Read its last message, one JSON
block:

| The drafter's last message | What you do |
|---|---|
| `"result": "blocked"` | set the revision aside, with its `reason` |
| anything else | `adopt-questions.ts merge <slug> --revise`, commit as `NEXT` says, `revise-next` again |

A merge refused over the draft gate or a missing report → set it aside too:

```bash
node .claude/skills/adopt/scripts/adopt-questions.ts revise-skip <slug> --reason "<why>"
```

`git` commands that the merge or `revise-skip` prints park the files of the revision on a branch of their own: run them
first. Then commit as `NEXT` says, tell the user, and go on with `revise-next`. The slice stays drafted; the next pass
tries again.

## 5. The live round

```bash
node .claude/skills/adopt/scripts/adopt-questions.ts frontier
```

`NONE` → step 6. Otherwise ask the whole list in one numbered `grilling` round: `show` each question, name its `Q-` ID,
give your recommendation; one that hangs on another of the round waits for the next. Write every
answer after its `**Answer:**` – `ok`, a letter, or the user's words, complete – then `sync` and steps 3 and 4, and ask
`frontier` again. When only what the user leaves for later remains → step 6.

- `RECHECK`: the basis of an applied answer moved – ask whether it stands, and write a changed one after
  `**Answer:**`, then `sync`. Either way make the files say it, run `applied Q-NNN` and commit: it is not in the apply
  list.
- A new matter: open its hotspot in `events.yaml` (needed for `boundary`, `lifecycle`, `invariant` and
  `missing-behaviour`), write the question to `.kataster/adopt/question.json` – the shape of a report question
  (`DRAFT.md`, *Questions*) plus its `slice`, `after` naming `Q-` IDs, `recommended` being what the files say now – and
  run `node .claude/skills/adopt/scripts/adopt-questions.ts add --file .kataster/adopt/question.json`.

## 6. Finish the slices

```bash
node .claude/skills/adopt/scripts/adopt-questions.ts closable
```

For each `CLOSABLE` slice in turn:

1. **Phase 5** of `SKILL.md`, the safety net for its confirmed rules – including what the draft left to it: hard
   conventions in the root `AGENTS.md` and path rules.
2. **Phase 6**, the gap register; show the user the table. Stories they want are a later
   `/adopt <scope> --stories`.
3. **Phase 7**: the report `docs/domain/adoption/<YYYY-MM-DD>-<slug>.md`, the `repo-map.ts` command or commands of the
   `CLOSABLE` line, the two validators.
4. `node .claude/skills/adopt/scripts/adopt-questions.ts adopted <slug>`, commit as `NEXT` says, and go on with `THEN`.

## 7. End of the pass

Also when the user wants to stop: first finish or set aside a revision under way and commit what is applied.

1. `node .claude/skills/adopt/scripts/adopt-questions.ts render`; when it says `WRITTEN`, commit as `adopt: questions`.
2. `node .claude/skills/event-storming/scripts/validate-events.ts`,
   `node .claude/skills/user-stories/scripts/validate-stories.ts` and
   `node .claude/skills/adopt/scripts/adopt-questions.ts check`. Repair and commit what is red.
3. `node .claude/skills/adopt/scripts/adopt-state.ts finish`. `PR` → every slice is adopted: sub-step 4. `ASK` → ask
   the user **once** whether to open the pull request now or go on later with `/adopt answers`; later → sub-step 5.
4. `node .claude/skills/adopt/scripts/adopt-state.ts summary --out .claude/state/adopt-marathon-pr.md`,
   `git push -u origin <run branch>`, `gh pr create --base <default branch> --title "Adopt <run>" --body-file
   .claude/state/adopt-marathon-pr.md` (without `gh`: the compare URL the push prints), then
   `node .claude/skills/adopt/scripts/adopt-state.ts finish --pr <url>`. When it prints `LEFT` lines, write the summary
   again and put it into the pull request (`gh pr edit <url> --body-file …`). **The user merges.**
5. Tell the user: the pull request or why there is none, the slices adopted, those still drafted with their open
   questions, and revisions set aside with their parked branches.
