# Spec: Adopt marathon

Status: implemented, experimental · brief of 2026-12-07, kept as written · 2026-12-08

This is the handoff for planning an unattended `/adopt` run. Read it fully, then read `.claude/skills/adopt/SKILL.md`,
`.claude/skills/marathon/SKILL.md` (+ `RESUME.md`, `END.md`), `.claude/lib/marathon.ts`, `.claude/lib/slices.ts`,
`.claude/skills/adopt/scripts/repo-map.ts` and `guide/brownfield.md` before planning. The chat that produced it is not
needed.

## Goal

`/adopt` recovers the domain of a brownfield repository slice by slice, but every slice needs the user for the whole
session: Phase 4 (the grilling) sits in the middle. In a large monorepo that means many sessions of sitting next to
the agent while it does work that needs no one – mapping, evidence, drafting.

The adopt marathon splits the two:

1. **`/adopt --marathon`** works through several slices **without the user**: repository map, slice plan, evidence,
   draft. Every uncertainty becomes a **question** in one document instead of a grilling round.
2. The user answers the document whenever they have time.
3. **`/adopt answers`** applies the answers, revises what they invalidate, runs a **short live grilling** for what
   the document could not settle, and only then finishes the slices (safety net, gap register, report, marked
   adopted).

The value is the same as the marathon's for stories: the user is needed at one checkpoint, not throughout.

## Confirmed design decisions

- **Entry points:** `/adopt --marathon [options]`, `/adopt --marathon resume`, `/adopt answers`. One skill, no new
  `/survey`. The single-slice `/adopt` stays exactly as it is.
- **Base:** current `main`. Independent of the feature-spec change.
- **Answers flow back** through the document **plus** a short live grilling for open, branching or "let's talk"
  answers. Not document-only: a static questionnaire loses the follow-up question an answer triggers.
- **Both harnesses.** Claude Code and OpenCode, like every other skill (`.opencode/` copies with identical prose,
  harness-specific frontmatter).

## Hard rules (carried over from `/adopt`, non-negotiable)

- No production code changes. In the marathon also **no tests and no checks** – Phase 5 needs confirmed rules and
  moves to `/adopt answers`.
- Never `target`. The marathon writes `as-is` with evidence or `unresolved` with an open hotspot – nothing else.
- Never present an inference as a fact. Every uncertainty is a question with evidence.
- One concept or domain plus at most one shared library **per slice**. The marathon does several slices, each
  still a proper slice.
- No stories. `--stories` is not available in the marathon.
- `docs/domain/context-map.md` (target) is never written.

## The main risk and how the design must answer it

The story marathon builds on **approved** stories. The adopt marathon builds drafts on drafts: slice 3 reuses the
terms of slice 1, which nobody has confirmed yet. One answer that changes a term of slice 1 can make parts of slices
2–5 wrong. The plan must show how each of these holds:

1. **Order by dependency.** Shared libraries and upstream contexts first; the repository map already has the edges
   (internal dependencies, consumers, adoption ranking, concept clusters). Planning is deterministic (a script), not
   the model's choice.
2. **Traceability.** Every question names what depends on its answer (`BC-`, `AGG-`, `CMD-`, `EVT-` IDs, terms,
   slices). Every slice records the IDs and terms it drafted and the earlier questions it built on. An answer that
   changes something marks exactly the dependent slices for revision.
3. **A limit on uncertainty.** `--max-slices` (default 4) **and** a question limit (default ~60 open questions):
   the run stops when there are too many unanswered questions to build on, even if slices are left.

## `/adopt --marathon`

**Setup** – clean tree, default branch, up to date (as in the story marathon). Cut a run branch
`adopt/<date>`. Refuse if a story marathon or another adopt run is active on this checkout.

**Plan** – run `repo-map.ts`, then a new deterministic planner that picks the next slices: not adopted yet, ordered
upstream-first, concept slices preferred in layered repositories, each with its resolved scope (`slice.ts`).
The plan is stored in the run state and shown in the final summary.

**Per slice (the loop)**

1. Phase 1 without questions: scope from the planner, intent = domain model, languages from the profile.
2. Phase 2 as today: `repo-analyst` subagents, one per lens, read-only. Their reports go to files under the git-ignored
   `.kataster/`, not into the orchestrator's context.
3. Phase 3 as today, done by a **new drafter agent** that reads the analyst reports and writes the draft artifacts
   (`CONTEXT.md`, `events.yaml`, `context-map.as-is.md`, `data-model.md`, `conventions.md`, proposed ADRs, package
   or slice docs). It returns a small JSON report: IDs and terms drafted, hotspots opened, questions written,
   earlier questions it built on. The orchestrator reads only that JSON – its context has to survive n slices.
4. Validate (`validate-events.ts`). Red → the slice is reset to its start commit and recorded as failed with the
   reason; the run goes on. Two failures in a row end the run.
5. Commit per slice: `adopt <slug>: draft`.

Phases 4–7 do not run in the marathon. The slice is **drafted**, not adopted: `repo-map.ts --adopt…` runs only after
the answers.

**End** – regenerate the questions document, write a run summary (slices drafted/failed/left, questions by impact,
what to answer first), stop on the run branch. No pull request yet: the answers come first.

**State and resume** – a state file under `.claude/state/` changed only through a script with exit codes, exactly
like `marathon-state.ts` (lock, atomic write, `NEXT`/`STOP` lines, `status`, budget in tokens/USD optional). An
interrupted run continues with `/adopt --marathon resume`. Reuse what `lib/marathon.ts` and `lib/lease.ts` already
solve (lock, atomic write, session guard) instead of copying it; do not change the story marathon's behaviour.

## The questions document

The deliverable the user works with. It stands or falls with how fast a person can answer it.

- One file in `docs/domain/adoption/`, generated and validated by a script; the user writes only answers into it.
- Each question: ID, kind (term, boundary, lifecycle, invariant, missing behaviour, architecture, tooling, shared
  library, intent – the order of Phase 4), the slice, the question, **evidence** (paths, lines, commits),
  a **recommended answer**, the options with their consequence, what depends on it, the hotspot it belongs to.
- Sorted by **impact** (how much depends on the answer), not by slice.
- Answer forms: accept the recommendation with one word; a free answer; "talk" → goes to the live grilling; empty →
  stays open.
- A question can depend on another question; the document shows that, and answering the earlier one first is the
  recommended order.
- Hotspots stay the single source of open domain questions in `events.yaml`; the document references them and does
  not duplicate their state. Terms marked `[OPEN]` in `CONTEXT.md` and proposed ADRs get questions too.

## `/adopt answers`

1. On the run branch. Parse and validate the document; list answered, open, "talk".
2. Apply every answered question immediately, as Phase 4 does today: `CONTEXT.md`, `events.yaml` (hotspot
   `resolved` + `resolution`, aggregate status as the answer says – `target` only when the user chose it), ADR
   status, package docs.
3. **Ripple:** slices that built on a changed answer are revised (drafter in a revise mode with the answers as
   input), which may produce new questions.
4. **Short live grilling** (grilling rules: numbered, recommended answer, whole frontier per round) for "talk"
   answers, new questions from the ripple, and answers that contradict each other.
5. Every slice whose questions are all closed: Phase 5 (safety net), Phase 6 (gap register), Phase 7 (report),
   `repo-map.ts --adopt…`. Slices with open questions stay drafted and are named.
6. Validators, then the pull request for the run branch – the user's checkpoint, as in the story marathon.

`/adopt answers` can run several times; each run picks up what is still open.

## Out of scope

Parallel slices · repositories other than the current one · auto-merge · stories from the marathon ·
changes to the single-slice `/adopt` flow beyond moving text into on-demand files.

## Constraints for the implementation

- `adopt/SKILL.md` is already ~3,350 words. Put the marathon and the answers flow into separate files read on
  demand (as `implement/` and `marathon/` do) and add their limits to `test/skill-size.test.mjs`. Base-load limits
  in `test/base-load.test.mjs` (descriptions ≤ 200 characters) apply to new agents.
- Logic in `.claude/lib/` as pure functions testable without a repository or an agent; scripts are thin.
  Tests with `node:test` and fixtures, like `test/feature-intake.test.mjs`.
- Unattended means `dontAsk` mode: check what `permission-rules.ts` and the settings need for the new agent and
  scripts; JSON for scripts goes through files, not heredocs (see the story marathon).
- `npm test` green after every step of the plan.
- Docs: `guide/brownfield.md`, `CHANGELOG.md` (Unreleased), the `AGENTS.md` block, the README command list.

## Decisions left to the plan (decide and give the reason)

- The exact format of the questions document and how it is parsed (one Markdown file with structured blocks vs.
  YAML + generated Markdown).
- Whether the hotspot schema gets new optional fields (kind, slice, evidence) or questions live only in the document.
- How the ripple is computed (which IDs/terms count as "changed").
- How much of `lib/marathon.ts` is shared vs. a separate `lib/adopt-marathon.ts`.
- The default question limit and how "impact" is scored.
- The drafter agent's tools and write scope (docs and package docs only), and its JSON report shape.
