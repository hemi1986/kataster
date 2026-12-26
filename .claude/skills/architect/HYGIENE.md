# Keeping the decision log readable

Every ADR that binds is a line in every context pack, and past a few dozen nobody reads them all. This is the tidy-up:
few ADRs, each saying what holds today. Do it when the user asks for it – never as a side effect of another task.

## 1. Ask what there is to tidy

`node .claude/skills/domain-model/scripts/q.ts adr hygiene` reads `docs/adr/` and changes nothing.

| Section | What it is | What to do |
|---|---|---|
| Undecided | `proposed` ADRs, oldest first | Ask the user per ADR: accept, reject or still open. Only the user sets the status. |
| History in the text | an accepted ADR with a dated section or a change log | Rewrite it so that it states the decision as it holds today, and drop the section. |
| Broken replacements | `superseded by` names an ADR that is missing, `proposed` or `rejected` | Show it to the user: the replacement gets decided, or the old ADR binds again. Both are the user's. |
| Replaced | `superseded` or `deprecated` ADRs still in `docs/adr/` | Move the links, delete the file (step 4); a project that keeps them moves them aside (step 5). |
| Misplaced | an ADR in `docs/adr/superseded/` that is not superseded | Move it back to `docs/adr/`; it may still bind. |
| Same topic | binding ADRs where one names another often, or whose titles overlap | Candidates, not findings. Read each (`q adr NNNN --full`) and sort the group (step 2). |

## 2. Sort each group

- **They decide different things.** Leave them and say so in one line. Nothing is written.
- **One has overtaken the other.** The later ADR already states everything that still holds of the earlier one:
  propose to delete the earlier one (step 4).
- **Together they are one decision.** A reader needs all of them to know what holds: propose a merge (step 3).

Go through the groups with the user one at a time, with your recommendation and one sentence of reason. Ten
proposals in one question get ten unread answers.

## 3. Merge into one of them

Once the user agrees, rewrite the ADR that most links point to and take the others in:

- the decision as it holds today, in the present tense – not the story of how it got there;
- the reasons that still carry it; a reason that no longer applies is left out;
- every driving requirement that still applies, with its path.

A merge decides nothing new. A contradiction between the ADRs, or a question none of them answers, is a question for
the user or a hotspot – the merge does not settle it. And the result must be clearly shorter than what it replaces; if
it is not, leave the ADRs as they are.

## 4. Move the links, then delete

For each ADR that goes: `git grep -nE "ADR[- ]?NNNN|docs/adr/NNNN"`, point every hit in code, docs and open stories at
the ADR that holds, then delete the file. `done` stories stay as they are; git has the deleted text. Put it all in one
commit that names the numbers.

## 5. Or keep them aside (optional)

A user who wants to keep the superseded ADRs readable next to the others has them in `docs/adr/superseded/`. The scripts read
both folders, so `q adr NNNN`, this list and the context pack find a moved ADR as before. Only when the user asks:

- `git mv` each ADR whose status is `superseded by ADR-NNNN`, file name unchanged. No other status moves.
- Adjust the relative links to and in the moved files.
- Commit the move on its own, and run `q adr hygiene` before and after: apart from *Replaced* and *Misplaced* it lists
  the same.

## Never

- change or delete an ADR the user has not decided on
- delete an ADR that something other than a `done` story still links to
- renumber an ADR or use a deleted number again
- move an ADR aside that is not superseded
- set `accepted` or `rejected`
- merge ADRs only because the script grouped them
