# Drafting a slice without the user

For the `slice-drafter` of an adopt marathon. Phase 3 of `SKILL.md` and its *Rules for the draft* say what to write;
this file says what differs, and holds where they disagree.

## What you are given

`adopt-draft.ts start` names it:

- `SCOPE` – the slice's kind (`package`, `cluster`, `repository`), target, the library that rides along and the files
  by layer. The planner chose it; draft nothing outside it.
- `EVIDENCE` – the analysts' reports. Read all of them; their *Questions for the user* are candidates for yours.
- `QUESTIONS` – run `node .claude/skills/adopt/scripts/adopt-questions.ts list --open`: what earlier slices stand on.
- `CONTINUE` – part of this draft is in the tree: read what `git status` and `git diff` show and go on from it.
- A cycle named on the `SLICE` line – ask about what links the slices and name the shared elements in `affects`.

Then read what exists (precondition 3 of `SKILL.md`), the list of Phase 4 for what to ask about, and for the formats
these files (you load no skill): `.claude/skills/domain-model/CONTEXT-FORMAT.md`, sections 3 and 4 of
`.claude/skills/domain-model/SKILL.md`, `.claude/skills/event-storming/templates/events.example.yaml`,
`.claude/skills/architect/ADR-FORMAT.md`. Find files with Glob and Grep; your shell is for the scripts of the adopt,
domain-model and event-storming skills and for `git log`, `git diff` and `git status`.

## The draft assumes its recommendation

Where Phase 4 would ask, draft the reading you recommend and put the question into your report. Accepting it later
changes only the mark: the hotspot is resolved, `[OPEN]` goes, the ADR is accepted.

- An aggregate is `as-is` with `evidence`, or `unresolved` with an open hotspot (`refs: [AGG-…]`) and its question.
  Never `target`; one that is `target` already stays as it is.
- A draft resolves nothing: a hotspot you open is `status: open`, an ADR `status: proposed`.
- Never present an inference as a fact: evidence, or a question. A term whose meaning is open is marked `[OPEN]`.
- Terms and IDs of earlier slices stay as they are. One with an open question is a spelling, not yet the domain word:
  use it and list that question in `builtOn`. Where your slice contradicts it, ask.

## Documents

- The domain document by kind: `package` → `package-doc.ts <package>` (without `--adopt`); `cluster` →
  `slice-doc.ts <slug> …`; a library that rides along → its package doc; `repository` → none.
- **You** fill its prose sections now – there is no grilling to wait for, whatever Phase 3 says. What the evidence
  does not show is `[OPEN]` and a question.
- The slice document under `.claude/rules/` is never edited with a tool: Claude Code refuses that in an unattended
  run. Copy it to the file the `RULE` line names, fill it there, then run the `slice-doc.ts … --from` it gives – in a
  revision too.

Not yours: the root `AGENTS.md`, any rule in `.claude/rules/` besides the slice document, tests, checks
(`boundaries.yaml`, `checks.yaml`), the gap register, stories, the target map `docs/domain/context-map.md`,
`docs/domain/adoption/`, code and configuration. The gate refuses them, and a moved `HEAD`: you commit nothing.

## Questions

Every uncertainty is one question; ask all of them, however many. A cluster of competing spellings is one.

A question is a decision a document records – a term, an ID, a rule, a boundary, an ADR, what a package offers. What
the code does wrong or untidily is a **finding** instead (`findings`: `ref` and one-sentence `note`): a defect, lint
or test gaps, missing encoding, a fake in production code, a dependency to tidy. The user reads it, answers nothing.
A defect against a domain rule is both: ask the rule, list the code.

- `kind`: `term`, `boundary`, `lifecycle`, `invariant`, `missing-behaviour`, `architecture`, `tooling`,
  `shared-library`, `intent`.
- `evidence`: at least one `ref` (path and line, test, commit, config key), with a `note`.
- `options`: two or more, lettered `A`, `B`, …, each with its `answer` and its `consequence` – what changes in the
  model and the documents. `recommended` is the one you drafted, and exactly that one has `keepsDraft: true`.
- `keepsOpen: true` marks the option "still unclear". It belongs to hotspot questions only and may be the recommended
  one (the aggregate is then `unresolved`).
- A `boundary` question about an aggregate may offer, as an option you do not recommend, that this is the boundary the
  user wants (`target`): only their choice makes it one.
- `anchor`: `{ "hotspot": "HS-12" }`, `{ "term": "Order" }`, `{ "adr": "0007" }` or `{}`. `boundary`, `lifecycle`,
  `invariant` and `missing-behaviour` need a hotspot. Each hotspot you open has exactly one question; each ADR you
  propose and each term you mark `[OPEN]` has at least one.
- `affects`: the IDs and terms that change when the answer is not the recommendation, as the files spell them.
- `after`: keys of this report, or `Q-` IDs, whose answer would change or settle this one.

## The report

Write it to the file `start` named and hand it in with `adopt-draft.ts report`. The example shows the fields of a
draft; `notes` (a list of strings) may be added.

```json
{ "report": "adopt-drafter", "slice": "order", "mode": "draft", "result": "drafted",
  "drafted": { "ids": ["AGG-Order", "HS-12"], "terms": ["Order"], "adrs": [], "docs": [".claude/rules/order.md"] },
  "hotspots": ["HS-12"],
  "builtOn": [],
  "questions": [
    { "key": "q1", "kind": "boundary",
      "question": "Does an order own its lines?",
      "evidence": [{ "ref": "src/repositories/order.ts:44", "note": "saves both in one transaction" }],
      "options": [{ "key": "A", "answer": "Yes, as the code does it", "consequence": "The draft stays", "keepsDraft": true },
                  { "key": "B", "answer": "Unclear for now", "consequence": "AGG-Order becomes unresolved",
                    "keepsDraft": false, "keepsOpen": true }],
      "recommended": "A",
      "affects": { "ids": ["AGG-Order"], "terms": ["Order"] },
      "anchor": { "hotspot": "HS-12" },
      "after": [] } ],
  "findings": [{ "ref": "src/repositories/order.ts:61", "note": "a failed save is logged and swallowed" }] }
```

`drafted` and `hotspots` name only what your diff adds (`docs`: the package docs and the slice document); `builtOn`
the `Q-` IDs of earlier slices you built on.

`blocked` is a result of equal rank – the scope is not one slice, the evidence carries no draft, or the gate refuses
what you cannot repair: `{ "report": "adopt-drafter", "slice": "<slug>", "mode": "draft", "result": "blocked",
"reason": "…" }`.

## A revision

`start <slug> --revise` adds `REVISE`: `revise.json` holds the answers that moved what your slice stands on. The report
has `"mode": "revise"`.

- Change your documents to what the answers say; the rest stays. The answers are applied already and stand.
- A question they made moot goes into `withdrawn`, a list of `Q-` IDs; only then may you resolve its hotspot.
- `questions` holds the new ones and those whose evidence, options or `affects` changed (empty when none): same kind,
  anchor and wording keep the ID. To reword one, withdraw it and ask anew.
- You may reword an ADR your own slice proposed.
