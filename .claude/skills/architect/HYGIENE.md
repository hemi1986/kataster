# Keeping the decision log readable

A decision log grows by one file per decision and never shrinks. Past a few dozen ADRs nobody reads it whole, and
every ADR that binds is a line in every context pack. This is the tidy-up: fewer ADRs that bind, each saying what
holds today. Do it when the user asks for it – never as a side effect of another task.

## 1. Ask what there is to tidy

`node .claude/skills/domain-model/scripts/q.ts adr hygiene` reads `docs/adr/` and changes nothing.

| Section | What it is | What to do |
|---|---|---|
| Undecided | `proposed` ADRs, oldest first | Ask the user per ADR: accept, reject or still open. Only the user sets the status. |
| Changed in place | an accepted ADR with a dated section – the decision moved after it was accepted | Propose one new ADR that states the decision as it holds today (step 3). |
| Broken replacements | `superseded by` names an ADR that is missing, `proposed` or `rejected` | Show it to the user: the replacement gets decided, or the old ADR binds again. Both are the user's. |
| Misplaced | an ADR in `docs/adr/superseded/` that is not superseded | Move it back to `docs/adr/`; it may still bind. |
| Same topic | binding ADRs where one names another often, or whose titles overlap | Candidates, not findings. Read each (`q adr NNNN --full`) and sort the group (step 2). |

## 2. Sort each group

- **They decide different things.** Leave them and say so in one line. Nothing is written.
- **One has overtaken the other.** The later ADR already states everything that still holds of the earlier one:
  propose to supersede the earlier one by the later (step 4). No new ADR.
- **Together they are one decision.** A reader needs all of them to know what holds: propose a merge (step 3).

Go through the groups with the user one at a time, with your recommendation and one sentence of reason. Ten
proposals in one question get ten unread answers.

## 3. Write the merged ADR

A new ADR in the normal format (`ADR-FORMAT.md`), `status: proposed`:

- the decision as it holds today, in the present tense – not the story of how it got there;
- the reasons that still carry it; a reason that no longer applies is left out;
- every driving requirement the old ADRs cite that still applies, with its path;
- one line that names what it replaces: `Replaces ADR-0012 and ADR-0031.`

A merge decides nothing new. A contradiction between the old ADRs, or a question none of them answers, is a
question for the user or a hotspot – the merge does not settle it. And it must be clearly shorter than what it
replaces; if it is not, leave the ADRs as they are.

## 4. After the user accepts

Only then, in each replaced ADR, change `status: accepted` to `status: superseded by ADR-NNNN` – that line and
nothing else; the `protect-files` hook allows exactly this edit. The old files stay: they are the history, and a story that names a superseded ADR still gets its text in the context pack. Citations in stories,
feature specs and conventions stay as they are.

## 5. Move the superseded ones aside (optional)

When superseded ADRs crowd out those that bind, the user may want them in `docs/adr/superseded/`. The scripts read
both folders, so `q adr NNNN`, this list and the context pack find a moved ADR as before. Only when the user asks:

- `git mv` each ADR whose status is `superseded by ADR-NNNN`, file name unchanged. No other status moves.
- Adjust the relative links to and in the moved files. In an accepted ADR that is an editorial fix with its dated line.
- Commit the move on its own, and run `q adr hygiene` before and after: apart from *Misplaced* it lists the same.

## Never

- edit the text of an accepted ADR, beyond the status line and an editorial fix
- delete or renumber an ADR, or move one that is not superseded
- set `accepted` or `rejected`
- merge ADRs only because the script grouped them
