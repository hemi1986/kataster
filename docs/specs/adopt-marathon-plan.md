# Plan: Adopt marathon

Status: implemented, experimental · the plan of 2026-12-07 for `docs/specs/adopt-marathon.md`, kept below as the record; where
it differs from the code, the code holds · 2026-12-08

Read the brief first. This plan decides what the brief left open, shows how the design answers its main risk, fixes
the format of the questions document and cuts the work into steps that each leave `npm test` green. It contains
signatures and formats, no production code. Where the code differs from what the brief assumes, section 6 says so;
the nine questions that only the user could answer are decided (2026-12-07) and recorded as D8; section 7 holds
the risks that remain.

## 1. Shape of the solution

Two kinds of data, kept apart on purpose:

| | Where | Writer | Holds |
|---|---|---|---|
| **Run state** – mechanics | `.claude/state/adopt-marathon.json` (local, git-ignored) | `adopt-state.ts` only | limits, the plan, the open claim, failures in a row, why the run stopped |
| **Question store** – content | `docs/domain/adoption/questions-<run>.json` (committed) | `adopt-questions.ts` only | every question, every answer, and per slice what it drafted, reused and built on |
| **Questions document** – the view | `docs/domain/adoption/questions-<run>.md` (committed) | generated from the store; the user writes answers into it | what the user reads and answers |
| Work files | `.kataster/adopt/<run>/<slug>/` (git-ignored) | planner, analysts, drafter | `scope.json`, `evidence/<lens>.md`, `report.json`, `revise.json` |

New files:

```
.claude/lib/adopt-marathon.ts          planner, run state, transitions, draft gate, resume – pure, facts at the end
.claude/lib/adopt-questions.ts         store, IDs, impact, order, render, answer parser, changed elements, ripple – pure
.claude/skills/adopt/scripts/adopt-plan.ts        read-only: the plan and the next slice
.claude/skills/adopt/scripts/adopt-state.ts       the only writer of the run state
.claude/skills/adopt/scripts/adopt-draft.ts       the drafter's `start` and `report` (the counterpart of worker.ts)
.claude/skills/adopt/scripts/adopt-questions.ts   the only writer of the store and the document
.claude/skills/adopt/MARATHON.md  RESUME.md  DRAFT.md  ANSWERS.md
.claude/agents/slice-drafter.md   .opencode/agents/slice-drafter.md
test/adopt-plan.test.mjs  adopt-questions.test.mjs  adopt-ripple.test.mjs  adopt-state.test.mjs  adopt-answers.test.mjs
```

Changed files are named per step in section 5. Every script lives in `.claude/skills/adopt/scripts/`, which both
harnesses already allow (`src/install.mjs` `ALLOW`, `.opencode/opencode.jsonc`) – no new permission rule.

Run status: `running` (a session orchestrates; `phase: draft | answers`) · `waiting` (drafted, the answers are the
user's) · `finished`. Exit codes of all four scripts: `0` done · `1` refused, the message names what to fix ·
`2` usage · `3` the run has to stop – the convention of `marathon-state.ts`.

## 2. Decisions left to the plan

### D1 – Format of the questions document: JSON store plus generated Markdown

The store (`questions-<run>.json`) is the source; the Markdown is rendered from it and is the only place answers are
typed. The parser reads **two things** from the Markdown: the question ID in a heading and the text after
`**Answer:**`. Everything else in the file is regenerated on the next render.

*Why.* The document must be re-sorted and re-rendered several times (impact grows as later slices reuse earlier
terms; answered questions move down; a revision adds or withdraws questions). A file that is its own source would
have to round-trip evidence, options and dependencies through Markdown, and a formatter run over the file would break
it – the project already documents that hazard for generated files (`kataster doctor`). With a store the parser is
trivial and tolerant, the drafter hands in data that a schema checks (`lib/json-schema.ts`), and impact, order and
ripple are pure functions over one object. JSON, not YAML: nobody edits the store by hand, and
`docs/architecture/repo-map.json` + `repo-map.md` is the same pattern in the same repository.

*Rejected.* One Markdown file with structured blocks as its own source: one file less, but the generator would parse
its own output, and every edit outside an answer could corrupt a question silently.

### D2 – The hotspot schema stays as it is; questions live in the store and point at their hotspot

`events.schema.json` is not touched. A question carries an **anchor** – `hotspot: HS-n`, `term: <word>`,
`adr: NNNN` or none – and a hotspot-anchored question takes its open/closed state from the hotspot, never the other
way round. The store adds what a hotspot has no place for: kind, slice, evidence, options, recommendation, what
depends on the answer, the answer and what applying it changed.

*Why.* An open hotspot is printed whole by `q` and by the context pack (`lib/pack.ts`); evidence and options on the
hotspot would be paid for by every later story of that context. And not every question is a hotspot: an `[OPEN]`
term, a proposed ADR, a tooling or shared-library question have no place in `events.yaml`.

*Rejected.* Optional hotspot fields `kind`, `slice`, `evidence`: a second home for a subset of the questions, loaded
into every pack, with the term/ADR/tooling questions still needing the store.

Consistency is checked, not assumed (`adopt-questions.ts check`): every hotspot a slice opened has exactly one
question; a `boundary`, `lifecycle`, `invariant` or `missing-behaviour` question has a hotspot; every `unresolved`
aggregate of the slice has an open hotspot with a question; every `[OPEN]` term and every proposed ADR of the slice
has a question; a hotspot resolved outside the document closes its question (warning, the resolution is taken as the
answer).

### D3 – Ripple: computed from the diff, never from what a model says changed

1. **The draft assumes its recommendation.** The drafter drafts what it recommends, and every option says whether it
   `keepsDraft`. Accepting the recommendation therefore changes nothing but the anchor (hotspot resolved, `[OPEN]`
   removed, ADR status) – no ripple.
2. **Any other answer is applied by the main session, alone, and then diffed.** `adopt-questions.ts applied Q-n`
   compares `events.yaml` and the glossary files (`glossaryPaths` in `lib/config.ts`) between `HEAD` and the working
   tree and records the **changed set** on the question:
   - an **ID** counts as changed when it is removed, or its `name`, `context` or `aggregate` differs. A rename is a
     removal plus an addition. `evidence`, `description`, `invariants` and an aggregate's `status` do not count;
     hotspots are never in the set.
   - a **term** counts as changed when its entry is removed, its word changes, it is newly listed under an `_Avoid_`,
     or it moves to another context group. A reworded definition does not count.
   - `--also AGG-x,term:<word>` lets the session add to the set (it sees meaning a diff cannot); it can never remove.
3. **Dependents.** A slice other than the question's own is marked `revise` when it lists the question in `builtOn`
   or when its `reused` IDs or terms intersect the changed set. Nothing else is marked.
4. **One forward sweep.** Reuse only flows downstream in plan order, so marked slices are revised in plan order and a
   revision can only mark later slices. The loop ends.
5. **Contradictions.** An already applied question whose `affects` intersect the changed set is marked `recheck` and
   goes to the live grilling – its answer stood on something that just moved.

What a slice drafted and reused is computed too, from the diff `startCommit..` at the end of the draft: `drafted.ids`
are the IDs new in `events.yaml`, `drafted.terms` the new glossary entries, `reused.ids` the references from drafted
elements to IDs the slice did not draft, `reused.terms` the earlier glossary terms that occur in the added lines
(`pack.usedGlossaryEntries`). `builtOn` is the union of what the drafter reports and the open questions whose
`affects` intersect `reused`. The drafter's report is cross-checked against these and refused when it claims an ID
the diff does not contain.

*Rejected.* (a) The drafter or the answering session declares what changed: the traceability would be as good as a
model's diligence. (b) Any textual difference counts: every reworded sentence would send every later slice back.

### D4 – A separate `lib/adopt-marathon.ts`; shared primitives are reused, not copied

Reused as they are: `acquireLock`, `withStateLock`, `updateLease` (takes a path), `MarathonError` / `MarathonStop`
(exit 1 / exit 3), `currentBranch`, `branchExists`, `dirtyPaths`, `defaultBranch`, and from `lib/lease.ts`
`takeOrchestrator`, `takeWorker`, `supersedeWorker`, `isSuperseded`, `readLease`, `callerOf`, `isScheduling`.

Reused after a change that only adds a parameter whose default is today's value:

| Where | Change |
|---|---|
| `lib/marathon.ts` `runName(now, taken, prefix = "marathon")` | the branch prefix |
| `lib/marathon.ts` `writeJson` | exported |
| `lib/marathon.ts` `acquireLock` | `LockOptions.owner = "marathon-state.ts"` for the text of the lock error |
| `lib/lease.ts` `orchestratorError(lease, run, caller, takeover = "marathon-state.ts resume")` | the hint |
| `lib/lease.ts` | new constants `ADOPT_STATE_FILE`, `ADOPT_LEASE_FILE`, `ADOPT_REPORTS_DIR`; `runningRun(path)` already takes one |
| `hooks/marathon-guard.ts` | checks both pairs (state, lease); the story pair keeps its message word for word |
| `hooks/metrics.ts`, the OpenCode plugin | `--caller` also for `adopt-state.ts`, `adopt-questions.ts`, `adopt-draft.ts start\|report` |
| `hooks/protect-files.ts` | also `.claude/state/adopt-marathon*` and `docs/domain/adoption/questions-*.json` |

*Why separate.* The domain differs in every transition: a story run has claims with reviews, merges and a verify; an
adopt run has a plan, evidence, a draft gate and questions. `lib/marathon.ts` is 1,000 lines of story logic;
generalising `MarathonState` would change the file the brief says not to change in behaviour. The acceptance
criterion for the shared part is that `test/marathon*.test.mjs` pass **unedited**. The only intended change in
behaviour is the refusal of D8.7.

*Rejected.* (a) A generic "run" abstraction under both: a rewrite of tested code for one more caller. (b) Copying
lock, atomic write and lease: two places to fix the next lock bug.

### D5 – Question limit 60, impact = dependents

**Limit.** `--max-questions 60` (default), counted over the store: open, `talk` and answered-but-not-applied. It is
checked where the story marathon checks its limits – between slices, in `claim` – so a run can end up to one slice
above it. *Why 60:* with a recommendation on every question a person closes about one a minute; 60 is one sitting.
Past that the document stops being answered in one go, and later slices would build on answers that are days away.
With the default of 4 slices and 10–15 questions per slice the slice limit usually ends the run first; the question
limit is the brake for a repository that is more uncertain than expected.

*Rejected.* A per-slice limit: it would cut a slice's questions, and an unasked uncertainty is an inference
presented as a fact. A limit weighted by impact: harder to explain than a count, no better as a brake.

**Impact.** `impact = 5 × S + 3 × Q + E`

- `S` – other slices that depend on the answer: the question is in their `builtOn`, or their `reused` set intersects
  the question's `affects`
- `Q` – questions that come `after` it, transitively
- `E` – elements named in `affects` (IDs plus terms), capped at 10

The document shows the parts (`impact 21 · 3 slices · 1 question · 3 elements`). Order: impact descending, then the
kind in the order of Phase 4, then the ID – with one constraint: a question never appears before a question it
comes `after`. *Why:* the brief's risk is one answer invalidating other slices, so a dependent slice weighs most; a
dependent question is an answer that gets cheaper or moot; the element count separates what is left.

*Rejected.* The drafter rates impact (`high`/`medium`/`low`): a model's choice, not comparable across slices, and it
cannot grow when a later slice starts to reuse a term.

### D6 – The `slice-drafter` agent

| | Claude Code | OpenCode |
|---|---|---|
| Tools | `tools: Read, Glob, Grep, Write, Edit, Bash` – no `Agent`, no `AskUserQuestion`, no web | `subagent`, `question`, `webfetch`, `websearch` deny |
| Model, effort | `opus`, `high` – the reason of `domain-architect`: a mistake runs through every later slice | – (no model in OpenCode agents) |
| Write scope, early | `PreToolUse` hook on `Write\|Edit`: a new mode of `path-guard.ts` that asks `isDraftPath` | `edit` rules: `*` deny, then the allowed globs, then the forbidden ones (last match wins) |
| Shell | whatever the project allows; the gate below catches what it must not do | `shell` `*` deny, then `node .claude/skills/adopt/scripts/*`, `…/domain-model/scripts/*`, `…/event-storming/scripts/*`, `git log *`, `git diff *`, `git status *` |

**Write scope** – one pure function, `isDraftPath(path, glossaryPaths)`, used by the hook and by the gate:

- allowed: the glossary files, `docs/domain/events.yaml` (and the `event-storming.md` the hook renders from it),
  `docs/domain/context-map.as-is.md`, `docs/architecture/data-model.md`, `docs/engineering/conventions.md`,
  `docs/product/vision.md`, new `docs/adr/NNNN-*.md`, `<dir>/AGENTS.md` and `<dir>/CLAUDE.md` below the root (package
  docs), `.claude/rules/*.md` (the slice document of `slice-doc.ts`), `.kataster/adopt/`
- never: `docs/domain/context-map.md`, `docs/stories/`, `docs/domain/adoption/`, `docs/domain/gap-register.md`,
  `docs/architecture/boundaries*`, `docs/engineering/checks.yaml`, the root `AGENTS.md`, and everything else – code,
  tests, configuration

The root `AGENTS.md` and path rules from `rule-doc.ts` are Phase 3 in the single-slice flow but hold *hard
conventions*; those need a confirmed rule and move to `/adopt answers` with Phase 5.

**The gate** – `draftErrors(facts): string[]`, run by `adopt-draft.ts report` (so the drafter can repair) and again
by `adopt-questions.ts merge` (so nothing unchecked is committed): `HEAD` is still the slice's start commit; every
changed path passes `isDraftPath`; `validateEvents` is green; no aggregate added or changed by the diff is `target`
or without a `status` (a missing status means `target`); new ADRs are `status: proposed`; the report matches the diff
(D3); every question is valid and anchored (D2). This gate is the enforcement in both harnesses; the hook and the
OpenCode rules only fail earlier.

**The report.** The full report is a file; the drafter's last message is the summary `adopt-draft.ts report` prints,
verbatim. The orchestrator reads only the summary.

```json
{ "report": "adopt-drafter", "slice": "order", "mode": "draft",
  "result": "drafted",
  "drafted": { "ids": ["BC-Ordering", "AGG-Order", "CMD-PlaceOrder", "EVT-OrderPlaced"], "terms": ["Order", "Order line"],
               "adrs": ["0007"], "docs": [".claude/rules/order.md"] },
  "hotspots": ["HS-12", "HS-13"],
  "builtOn": ["Q-003"],
  "withdrawn": [],
  "questions": [
    { "key": "q1", "kind": "term",
      "question": "…", "evidence": [{ "ref": "src/services/orderService.ts:12", "note": "class OrderService" }],
      "options": [{ "key": "A", "answer": "…", "consequence": "…", "keepsDraft": true },
                  { "key": "B", "answer": "…", "consequence": "…", "keepsDraft": false }],
      "recommended": "A",
      "affects": { "ids": ["AGG-Order"], "terms": ["Order"] },
      "anchor": { "term": "Order" },
      "after": [] } ],
  "notes": ["vision.md exists – left alone"] }
```

- `result`: `drafted` or `blocked` (with `reason`) – `blocked` is a result of equal rank, as in the worker mode: the
  slice is recorded as failed with that reason.
- `kind`: `term`, `boundary`, `lifecycle`, `invariant`, `missing-behaviour`, `architecture`, `tooling`,
  `shared-library`, `intent`.
- `key` is local to the report; `after` may name a local key or a `Q-` ID of an earlier slice. The store gives out
  the `Q-` IDs (as the orchestrator alone gives out ADR numbers).
- every question has at least two options and one `recommended`; exactly the recommended one has `keepsDraft: true`.
- an option that leaves the hotspot open says so with `keepsOpen: true` (D8.9).
- `anchor`: `{ "hotspot": "HS-12" }`, `{ "term": "Order" }`, `{ "adr": "0007" }` or `{}`.
- `mode: "revise"` adds `withdrawn` – questions the revision made moot.

The summary (the last message):

```json
{ "report": "adopt-drafter", "slice": "order", "mode": "draft", "result": "drafted",
  "ids": 14, "terms": 6, "hotspots": 5, "questions": 11, "builtOn": ["Q-003"],
  "file": ".kataster/adopt/2026-12-07/order/report.json" }
```

*Rejected.* (a) The main session drafts: its context would hold three analyst reports per slice and not survive four
slices. (b) A drafter without a shell (like `domain-architect`): it could not run `q`, `package-doc.ts`,
`slice-doc.ts` or hand in its report under the lease. (c) Questions in the last message: eleven questions with
evidence per slice is exactly the load the brief keeps out of the orchestrator.

### D7 – Decisions the brief did not list but the design needs

- **The planner plans once.** `adopt-state.ts plan` stores the whole ordered plan after the map is fresh; `claim`
  takes the first entry that is not drafted, failed or blocked. The run changes documentation only, so the plan
  cannot go stale within the run.
- **A slice below a failed slice is not drafted.** It is listed as *left – waits for `<slug>`*; the run goes on with
  slices that do not depend on the failed one.
- **A slice too large to be a slice is not planned.** When `resolveSlice` truncates the scope (`maxFiles`) or finds
  no seed, the unit is listed as *left – needs a person to cut the scope*. A concept slice that two import steps take
  past the cap is first tried with one (`conceptScope`, added 2026-12-08): through a barrel file that re-exports a
  whole package, the second step reached nearly every concept, and a trial plan of a real repository left 13 of 14.
- **A library rides along only when one slice uses it.** A shared library is a slice of its own, planned before its
  consumers – except a library with exactly one unadopted consumer, which is that consumer's "at most one shared
  library".
- **`target` in `/adopt answers`.** The drafting run never writes `target` (gate). `applied` accepts an aggregate
  that became `target` only when the applied question is a `boundary` question, the answer does not just keep the
  draft, and the aggregate is named in `affects` or was created by that answer with `status: target` written out
  (extended with the user, 2026-12-08: no question can name an aggregate that does not exist yet).
- **Nothing commits or resets inside a script.** Commits are the orchestrator's own `git` commands, judged by the
  project's permission rules like in the story marathon; the scripts verify afterwards. A script that committed or
  reset internally would run under the pre-approved `adopt/scripts/*` rule and so get around a project's `deny` –
  the rule *never loosen a project's permissions*.
- **Failures in a row:** `--max-failures`, default 2 (the brief's number; the story marathon's default is 3).

### D8 – Decided with the user (2026-12-07)

The first version of this plan left these open; each is listed with the alternative that was not taken.

1. **The analysts file their own report.** `repo-analyst` gets `Write`, guarded to `.kataster/adopt/`
   (`path-guard.ts .kataster/adopt/` in Claude Code; in OpenCode an `edit` allow for `.kataster/adopt/*` after the
   `*` deny), and one sentence: *when the task names a report file, write the report there and answer with one
   line*. The single-slice flow names no file and behaves as today. *Not taken:* a second agent with the same prose
   (~70 duplicated lines per harness, one more description in the base load); the orchestrator writing the files
   (about twelve reports – roughly 30k tokens at four slices – through the context the brief protects).
2. **A failed draft is parked, not discarded:** `git switch -c adopt/<run>-failed-<slug>`, `git add -A`,
   `git commit -m "adopt <slug>: failed draft"`, `git switch adopt/<run>`. The run branch is back at the start
   commit, the draft is there to see why it failed, and only commands of the README's *Allow* column are used. The
   summary names every parked branch with the command that deletes it. *Not taken:* `git reset --hard` and
   `git clean` – the README tells users to deny both for an unattended run.
3. **The pull request is opened when every slice of the run is adopted – or when the user says so.**
   `/adopt answers` is attended: at the end of a pass with drafted slices left, the session asks once whether to
   open it now or go on later. Nothing pushes to an open pull request as a matter of course. A slice that is still
   drafted when the run is merged stays a draft for the single-slice `/adopt <scope>`; the planner skips it
   (`drafted`), and its open questions stay in the finished run's document (section 7). *Not taken:* a draft pull
   request from the first pass on, pushed to by later passes; carrying leftover slices into the next run's store –
   decided again once it has happened.
4. **A layered repository without computable edges is ordered by score and name**, and the plan and the summary
   say so (`PLAN` line *"no dependency order: imports of <language> are not read"*). Order reduces revisions;
   traceability and the ripple hold without it. *Not taken:* refusing more than one cluster – it would shut out the
   layered Java, Go and Python repositories the marathon is for.
5. **No budget in the first version.** The state has no budget fields and the scripts no budget options; the slice
   limit and the question limit bound a run. Real runs are measured first; a budget then gets its own change with a
   metrics target for an adopt run. *Not taken:* `--budget-tokens` / `--budget-usd` now – a new target in
   `lib/metrics.ts`, phase marks in two skill files and a report section, sized without a single measured run.
6. **No line in the installed `AGENTS.md` block.** The block is every session's base load, and `/adopt --marathon`
   is user-invoked like `/marathon`, which has none. The contract goes into this repository's `AGENTS.md` only.
7. **`marathon-state.ts start-run` refuses while an adopt run is `running`** – not while one is `waiting`. This is
   the one deliberate change to the story marathon's behaviour: one check, one new test, the existing tests
   unedited. The case is rare (a drafting run's tree is dirty most of the time, and `start-run` refuses that
   already) but the damage is a branch switched under a drafter. *Not taken:* leaving the story marathon untouched.
8. **The accept words stay fixed:** `ok`, `yes`, `y` and the option letter, like status values. A `ja` is a free
   answer – the session reads it, nothing is lost. *Not taken:* words per `languages.artifacts` in `project.json` –
   a second parse surface for something a letter already does.

9. **"Still unclear" is an answer.** An option may leave its hotspot open (`keepsOpen: true`, only on a question
   anchored to a hotspot, and it may be the recommended one). Once it is applied the question is closed – it leaves
   *Open*, no longer counts towards the question limit and no longer keeps its slice from being adopted. The hotspot
   stays open in `events.yaml`, so a story on that aggregate still cannot become `ready`. This is the one exception to
   D2. It holds for `accept` and option answers; a free answer that leaves the matter open goes to the live round,
   where the user picks that option. Step 5 adds the field to the option (store, report, type), changes
   `questionState` and lets `appliedErrors` accept the open hotspot. *Not taken:* the slice stays a draft until the
   hotspot is resolved – an answered question would count towards the limit and block its slice for good.

## 3. How the design answers the main risk

### 3.1 Order by dependency

`adopt-plan.ts` is deterministic; the model only executes the `NEXT` line.

```ts
export interface SliceUnit {
  slug: string;                              // kebab-case, unique in the run
  kind: "package" | "cluster" | "repository";
  target: string;                            // package path, cluster name or "."
  library?: string;                          // path of the one shared library that rides along
  dependsOn: string[];                       // slugs of upstream units
}
export interface PlannedSlice extends SliceUnit {
  position: number;
  reasons: string[];                         // why here: "library, 4 consumers", "after shared-kernel", …
  cycleWith?: string[];                      // planned before these although it depends on them
  files: number; layers: string[]; lenses: 3 | 5;
}
export interface AdoptionPlan { slices: PlannedSlice[]; left: { slug: string; reason: string }[]; layered: boolean; notes: string[] }

export function sliceUnits(map: RepoMap, clusterEdges: ClusterEdge[]): { units: SliceUnit[]; layered: boolean };
export function planAdoption(input: {
  map: RepoMap; clusterEdges: ClusterEdge[];
  drafted: string[];                                             // drafted in an earlier run, not adopted
  scopes: Record<string, { files: number; seeds: number; truncated: boolean; layers: string[] }>;
}): AdoptionPlan;
export function nextSlice(state: AdoptRunState): { slice: PlannedSlice | null; blocked: { slug: string; waitsFor: string }[] };
```

- **Units.** A repository is *layered* when the map marks a layer package, or has no monorepo tooling and at least
  two concept clusters. Layered: the units are the clusters of `map.slices` plus the shared libraries – a layer
  package is never a unit (the brief's "concept slices preferred"). Otherwise: every package that is not a layer. No
  tooling and no clusters: one unit, the repository, with the five lenses.
- **Edges.** Between packages: `internalDeps` of the manifest graph (the tool graph is enrichment and absent in
  `--check`, so the plan does not depend on it). Between clusters the map has no edges (section 6, C3): the script
  computes them from the import graph – cluster A depends on cluster B when a file of A imports a file of B and not
  the other way round with more imports. Where the import graph reads nothing (not JS/TS), the clusters have no
  edges and are ordered by the tie-breaks alone; the plan says so (D8.4). The same holds between packages whose
  manifest dependencies the map does not read (Maven, Gradle, Bazel, `setup.py`, `Gemfile`).
- **Order.** Kahn's algorithm, upstream first. Adopted units and units drafted earlier count as done. Among the
  units that are ready: libraries before domains, then more dependents in the plan, then the adoption ranking's
  score, then the slug. A cycle is cut at the unit with the fewest unplanned dependencies (same tie-breaks) and
  recorded in `cycleWith` – the drafter is told, and the questions of both slices show the link.
- **Scope.** For every planned unit the script resolves the scope (`resolveSlice` for a cluster, the package path
  otherwise) and writes `.kataster/adopt/<run>/<slug>/scope.json`. The state holds the counts, not the file list.

### 3.2 Traceability

| Requirement of the brief | Where it holds |
|---|---|
| every question names what depends on its answer | `affects.ids` / `affects.terms` from the drafter, checked against `events.yaml` and the glossary; `slices` computed at every render and shown in the document |
| every slice records the IDs and terms it drafted | `store.slices[slug].drafted`, computed from the diff (D3) |
| …and the earlier questions it built on | `store.slices[slug].builtOn` – reported ∪ computed from `reused` |
| an answer that changes something marks exactly the dependent slices | `rippleOf(store, question, changed)` (D3, points 3–5) |

```ts
export interface SliceRecord {
  slug: string; kind: SliceUnit["kind"]; target: string; library?: string;
  status: "drafted" | "adopted";
  commit: string;                                   // the `adopt <slug>: draft` commit
  drafted: { ids: string[]; terms: string[]; adrs: string[]; docs: string[] };
  reused: { ids: string[]; terms: string[] };
  builtOn: string[];                                // Q- IDs
  revise: { because: string[]; ids: string[]; terms: string[] } | null;
  revisions: number;
}
export interface Question {
  id: string; slice: string; kind: QuestionKind;
  question: string; evidence: { ref: string; note?: string }[];
  options: { key: string; answer: string; consequence: string; keepsDraft: boolean; keepsOpen?: boolean }[];
  recommended: string;
  affects: { ids: string[]; terms: string[] };
  anchor: { hotspot?: string; term?: string; adr?: string };
  after: string[];
  answer: { form: "accept" | "option" | "free" | "talk"; option?: string; text: string; at: string } | null;
  applied: { at: string; commit: string | null; changed: { ids: string[]; terms: string[] } } | null;
  recheck?: string[];                               // Q- IDs whose answer moved its basis
  withdrawn?: { at: string; reason: string };
}
export interface QuestionStore { version: 1; run: string; branch: string; base: string; slices: Record<string, SliceRecord>; questions: Question[] }

export function questionState(q: Question, model: Obj | null): "open" | "talk" | "answered" | "applied" | "withdrawn";
export function changedElements(before: Snapshot, after: Snapshot): { ids: string[]; terms: string[] };
export function rippleOf(store: QuestionStore, question: string, changed: { ids: string[]; terms: string[] }):
  { revise: { slug: string; ids: string[]; terms: string[] }[]; recheck: string[] };
```

### 3.3 The limit on uncertainty

```ts
export interface AdoptLimits { maxSlices: number; maxQuestions: number; maxFailures: number }
export interface AdoptStopFacts { next: PlannedSlice | null; planReason: string | null; openQuestions: number }
export function stopReason(state: AdoptRunState, facts: AdoptStopFacts): string | null;
```

Checked in this order by `claim` (exit 3) and shown by `adopt-plan.ts` and `status`: the failures in a row,
**the open questions** (`≥ maxQuestions`: *"61 questions are unanswered (limit
60) – later slices would build on them"*), the slice limit, an empty plan or only blocked slices left. A claimed
slice is finished whatever the limits say. The summary names the slices that are left and why.

## 4. The questions document

`docs/domain/adoption/questions-<run>.md`. Fixed words (headings, `Answer`, `Recommended`, kinds, IDs) are English;
question, evidence notes, options and consequences are in `languages.artifacts`.

### 4.1 Rules

**Structure**

1. Frontmatter with the run and the counts (generated, never read back).
2. *How to answer* – five lines.
3. *Slices of this run* – one row per slice: scope, status, open questions, what it builds on.
4. `## Open` – every open and `talk` question, in the order of D5.
5. `## To recheck` – applied answers whose basis a later answer changed (only when there are any).
6. `## Answered` – one line per applied or withdrawn question: the answer, the commit, what it changed.

**A question block** starts at a heading `### Q-NNN · <kind> · slice <slug> · impact <n>` and ends before the next
heading of level 1–3. In it, in this order: the question (bold), `Evidence`, `Recommended`, `Options`,
`Depends on it`, `Hotspot` / `Term` / `ADR` and `After` on one line, then `**Answer:**`.

**What the parser reads** (`parseAnswers(markdown): { answers: Map<string, string>; errors: string[] }`):

- the ID from a heading that matches `^#{2,4}\s+(Q-\d{3,})\b`;
- the answer: from the first line of the block that matches `^\s*(?:>\s*)?\*{0,2}Answer\*{0,2}\s*:\s*\*{0,2}(.*)$`
  (case-insensitive) to the end of the block; quote marks, a closing `---` and blank lines at both ends are dropped.

Nothing else is read. An edit outside an answer is lost on the next render; the header of the document says so.

**How an answer is read** (`classifyAnswer(text, question)`):

| The answer, trimmed | Form | Meaning |
|---|---|---|
| empty | – | stays open |
| `ok`, `yes` or `y`, alone, any case, with or without a full stop | `accept` | the recommended option |
| one option letter, alone (`B`, `b.`, `B)`) | `option` | that option; an unknown letter is an error |
| `talk`, alone or followed by a note (`talk: only for B2B?`) | `talk` | goes to the live grilling with the note |
| anything else | `free` | the session applies it; what it cannot apply without a follow-up goes to the live grilling |

**Validation** (`adopt-questions.ts check`, and inside `sync`): exit 1 for an unknown option letter, a block for an
ID the store does not have, a question of the store without a block, two blocks with one ID. Warnings: an answer
to a question whose `after` question is still open (*"Q-002 is answered before Q-001 – Q-001 may reopen it"*), an
answer on an applied question that differs from the applied one (it becomes a `recheck`).

### 4.2 Example

Three slices were drafted in plan order – `shared-kernel`, `order`, `billing` – so the store gave out Q-001 to
`shared-kernel`, Q-002 and Q-003 to `order` and Q-004 to `billing`. The document sorts them by impact, not by slice.
It is shown after the user's first pass: Q-002 accepted, Q-003 (which depends on Q-002) still open, Q-001 answered
with the other option, Q-004 marked `talk`. The counts in the frontmatter are those of the last render.

````markdown
---
kataster: adopt-questions
version: 1
run: 2026-12-07
branch: adopt/2026-12-07
generated: 2026-12-07T21:40:12Z
open: 4
talk: 0
applied: 0
---

# Adoption questions – run 2026-12-07

Three slices were drafted from the code. Each question below is something the code could not settle.

- Write after **Answer:** – nothing else in this file is read, and everything else is regenerated.
- `ok` accepts the recommendation. A letter (`B`) picks that option. Anything else is your own answer.
- `talk` (with a note if you like) puts the question into the live round of `/adopt answers`.
- Empty stays open. The order is by impact: the first questions settle the most.
- When you are done, or want to stop: run `/adopt answers`. It can run as often as you like.

## Slices of this run

| Slice | Scope | Status | Open | Builds on |
|---|---|---|---:|---|
| `shared-kernel` | package `libs/shared-kernel` | drafted | 1 | – |
| `order` | concept `order` – 14 files in `api`, `services`, `repositories`, `db` | drafted | 2 | `shared-kernel` (Q-001) |
| `billing` | concept `invoice` – 9 files in `api`, `services`, `db` | drafted | 1 | `order` (Q-002) |

## Open

### Q-002 · term · slice `order` · impact 12

**One concept with three names. The code says `Order`, `Purchase` and `Checkout` – is it one concept, and which is
the domain word?**

Evidence
- `src/services/orderService.ts:12` – class `OrderService`, 31 uses of "order"
- `src/api/checkout.ts:8` – `POST /checkout` creates the same row
- `db/migrations/0004_purchases.sql:3` – the table is `purchases`
- `messages/en.json:118` – the UI says "Your order"

Recommended: **A**

Options
- **A** – One concept, "Order". `Checkout` is the UI action, `Purchase` is avoided.
  → The draft stays as it is.
- **B** – One concept, "Purchase" (the name of the table).
  → `AGG-Order`, `CMD-PlaceOrder` and `EVT-OrderPlaced` are renamed; the slice `billing` is revised.
- **C** – Two concepts: an Order is what the customer places, a Purchase is what was paid.
  → A second aggregate in `order`; the slice `billing` is revised.

Depends on it: `AGG-Order`, `CMD-PlaceOrder`, `EVT-OrderPlaced` · terms: Order · slices: `order`, `billing` · questions: Q-003
Impact 12 = 1 other slice · 1 question · 4 elements
Term: Order

**Answer:** ok

---

### Q-003 · boundary · slice `order` · impact 6

**Does an order own its lines, or are order lines changed on their own?**

Evidence
- `src/repositories/orderRepository.ts:44` – `save(order)` writes `purchases` and `purchase_lines` in one transaction
- `src/api/orderLines.ts:19` – `PATCH /order-lines/:id` changes one line without loading the order
- commit `3f2a9c1` – added that route, "quick fix for support"

Recommended: **A**

Options
- **A** – The order owns its lines: `AGG-Order` is the factual consistency boundary (`as-is`); the `PATCH` route is a
  candidate for the gap register.
  → The draft stays as it is.
- **B** – Unclear for now: `AGG-Order` becomes `unresolved` and the hotspot stays open.
  → No story on this aggregate can become ready until it is decided.
- **C** – Lines are their own aggregate, and that is the boundary you want (`target`).
  → A second aggregate `AGG-OrderLine`; your decision, recorded as such.

Depends on it: `AGG-Order` · slices: `order`, `billing`
Impact 6 = 1 other slice · 0 questions · 1 element
Hotspot: HS-12 · After: Q-002 – answer that one first

**Answer:**

---

### Q-001 · architecture · slice `shared-kernel` · impact 5

**Every service reads the clock through `libs/shared-kernel/src/clock.ts` – a decision, or a habit?**

Evidence
- `libs/shared-kernel/src/clock.ts:1` – `export const now = () => new Date()`
- 23 imports of `clock` in `src/services/`, 4 direct `new Date()` calls in `src/api/`

Recommended: **A**

Options
- **A** – A decision: ADR 0007 "Time is read through the kernel's clock" is accepted.
  → The draft stays as it is; the four direct calls are candidates for the gap register.
- **B** – A habit: ADR 0007 is rejected.
  → The convention is removed from `conventions.md`; the slice `order` is revised.

Depends on it: slices: `shared-kernel`, `order`
Impact 5 = 1 other slice · 0 questions · 0 elements
ADR: 0007

**Answer:** B

---

### Q-004 · invariant · slice `billing` · impact 2

**The code never creates an invoice for an order without lines – is that a rule, or has it just never happened?**

Evidence
- `src/services/invoiceService.ts:61` – `if (!order.lines.length) return null`, no error, no log
- `test/invoice.test.ts` – no test for an empty order

Recommended: **A**

Options
- **A** – A rule: "An invoice has at least one line." It is an invariant of `AGG-Invoice`.
  → The draft stays as it is; `/adopt answers` pins it with a characterization test.
- **B** – An accident: an empty order cannot exist, the check is dead code.
  → The invariant is removed; the check is a candidate for the gap register (dead).

Depends on it: `AGG-Invoice`, `CMD-IssueInvoice` · slices: `billing`
Impact 2 = 0 other slices · 0 questions · 2 elements
Hotspot: HS-17

**Answer:** talk: we do issue zero-value invoices for free trials – does that count as "without lines"?

---

## Answered

None yet.
````

What `adopt-questions.ts sync` prints for this document:

```
ANSWERED     Q-002 accept (A) · Q-001 option B
TALK         Q-004 – "we do issue zero-value invoices for free trials – does that count as 'without lines'?"
OPEN         Q-003 (after Q-002)
NEXT         apply Q-002, then Q-001 alone – node .claude/skills/adopt/scripts/adopt-questions.ts show Q-002
```

What follows from it: Q-002 is accepted, so its anchor is closed and nothing is marked. Q-001 is answered with the
option that does not keep the draft; `order` lists Q-001 in `builtOn`, so `applied Q-001` marks `order` for revision
– and only `order`: `billing` built on Q-002, not on Q-001. Q-004 goes to the live round. Q-003 stays open, and with
it the slice `order` stays drafted; `shared-kernel` has no open question left and can be finished.

## 5. Steps

Order: pure logic in `.claude/lib` (1–5), scripts (6–9), agent and skill texts (10–12), documentation (13).
`npm test` and `npm run typecheck --prefix .claude` are green after every step; each step is one commit.

### Step 1 – The planner

- **Goal.** Slices in upstream-first order as a pure function.
- **Files.** New `.claude/lib/adopt-marathon.ts`, `test/adopt-plan.test.mjs`. Changed `.claude/lib/slices.ts`:
  `importGraph` exported, new `clusterEdges(clusters, forward): ClusterEdge[]` (pure; the file reading stays in
  `importGraph`).
- **Change.** `sliceSlug`, `sliceUnits`, `planAdoption` (section 3.1). No state yet.
- **Tests.** A monorepo map: the library with three consumers first, its consumers by dependents and score; a
  single-consumer library rides along; adopted and earlier-drafted units are skipped and count as done. A layered
  map: clusters are the units, the layer package is none; cluster edges order them. A cycle is cut deterministically
  and recorded. A truncated or empty scope lands in `left` with its reason. A simple repository is one unit with
  five lenses. A layered repository without readable imports is ordered by score and name and carries the
  note. The same input gives the same plan (shuffled input order).
- **Accepted when.** The plan of every fixture is asserted entry by entry, with reasons.

### Step 2 – The question store, impact, order and the document

- **Goal.** Store in, document out; answers back in.
- **Files.** New `.claude/lib/adopt-questions.ts`, `test/adopt-questions.test.mjs`,
  `test/fixtures/adopt/store.json`, `test/fixtures/adopt/questions.md` (the document of section 4.2 as rendered,
  before the answers).
- **Change.** `storeErrors(raw)`, `mergeReport(store, slug, report, computed): QuestionStore` (gives out `Q-` IDs,
  resolves local keys, idempotent for a slice that is merged again before its commit), `impactOf`, `orderQuestions`,
  `renderDocument(store, model)`, `parseAnswers`, `classifyAnswer`, `applyAnswers(store, answers, now)`,
  `questionState`, `consistencyErrors(store, model, glossary, adrs)` (D2).
- **Tests.** Render equals the fixture byte for byte. Round trip: render → fill answers → parse → the four forms;
  `ok` variants, a lone letter, an unknown letter (error), `talk` with and without a note, a multi-line free answer,
  an answer in a quote, a document a formatter has re-wrapped. Order: impact first, never before its `after`
  question, stable. Impact grows when a second slice reuses a term. IDs: stable on a repeated merge, continued after
  the highest one. Every consistency rule of D2 has a failing fixture.
- **Accepted when.** The parser needs nothing but headings and answers – a test deletes every other line of a block
  and still reads the answer.

### Step 3 – Changed elements and the ripple

- **Goal.** D3 as pure functions.
- **Files.** Changed `.claude/lib/adopt-questions.ts`; new `test/adopt-ripple.test.mjs`.
- **Change.** `snapshot(model, glossaryEntries): Snapshot`, `changedElements`, `draftedAndReused(before, after,
  addedLines)`, `rippleOf`, `markRipple(store, question, changed, now)`, `reviseOrder(store, plan)`.
- **Tests.** The brief's own case: four slices, slices 2 and 3 reuse a term of slice 1, slice 4 does not – an answer
  that renames the term marks exactly 2 and 3. Accepting a recommendation marks nothing. A reworded definition marks
  nothing; a word newly under `_Avoid_` does. `name`/`context`/`aggregate` count, `evidence` and `status` do not. An
  applied question on a changed element becomes a `recheck`. A revision can only mark later slices.
- **Accepted when.** No function in this step reads a file or a clock.

### Step 4 – Run state and transitions

- **Goal.** The decisions of the drafting run, pure – the counterpart of the first half of `lib/marathon.ts`.
- **Files.** Changed `.claude/lib/adopt-marathon.ts`, `.claude/lib/marathon.ts` (`runName` prefix, `writeJson`
  exported, `LockOptions.owner`), `.claude/lib/lease.ts` (constants, the `takeover` parameter). New
  `test/adopt-state.test.mjs` (first part).
- **Change.**

  ```ts
  export interface AdoptClaim { slug: string; start: string; startCommit: string; phase: "evidence" | "draft" | "commit"; pass: number; resumed?: number }
  export interface AdoptRunState {
    version: 1; run: string; branch: string; base: string;
    status: "running" | "waiting" | "finished"; phase: "draft" | "answers";
    startedAt: string; limits: AdoptLimits; consecutiveFailures: number;
    plan: AdoptionPlan | null;
    claim: AdoptClaim | null;
    slices: Record<string, { outcome: "drafted" | "failed"; at: string; commit?: string; reason?: string; passes: number; questions?: number; parked?: string }>;
    stop?: { reason: string; at: string; pr: string | null };
  }
  export function adoptStateErrors(raw: unknown): string[];
  export function newAdoptRun(opts): AdoptRunState;
  export function applyPlan(state, plan): AdoptRunState;
  export function applyClaim(state, slug, startCommit, now): AdoptRunState;      // the planned slice only
  export function applyEvidence(state, slug, lensFiles): AdoptRunState;           // every lens file is there → phase draft
  export function applyMergedStore(state, slug): AdoptRunState;                   // phase commit
  export function applyDrafted(state, slug, facts: DraftedFacts, now): AdoptRunState;
  export function applyFailed(state, slug, reason, facts: FailedFacts, now): AdoptRunState;
  export function applyRelease(state, slug): AdoptRunState;
  export function orphanAction(claim, facts: OrphanFacts): "release" | "evidence" | "continue" | "report" | "commit";
  export function applyResume(state, facts, now): { state: AdoptRunState; action: … };
  export function applyAnswersStart(state, now): AdoptRunState;                   // waiting → running, phase answers
  export function applyFinish(state, opts: { reason?: string; pr?: string; openSlices: number }, now): AdoptRunState;
  export function stopReason(state, facts): string | null;                        // section 3.3
  export function nextStep(state, facts): NextStep;
  export function renderSummary(state, store): string;
  ```

  `applyDrafted` needs: on the run branch, a clean tree, `HEAD` is a new commit above `startCommit`, the store at
  `HEAD` holds the slice. `applyFailed` needs the tree back at `startCommit` (section 6, C2). `orphanAction`:
  `evidence` – lens files are missing, start only those analysts; `continue` – a dirty tree without a report that
  covers it: a fresh drafter goes on, the pass counts as a pass after a cut-off; `report` – the kept report covers
  the tree (a digest of the diff and the untracked files): go on with the merge; `commit` – the store is merged, the
  commit is missing; `release` – nothing was written.
- **Tests.** Every transition and every refusal; `stopReason` in its order, with the question limit one below, at
  and above; two failures in a row stop the run, a drafted slice resets them; a slice below a failed one is blocked;
  every `orphanAction`; `applyFinish` from both phases; the summary. Plus: `test/marathon*.test.mjs` are **not
  edited** and pass.
- **Accepted when.** The story marathon's tests are byte-identical to `main` and green.

### Step 5 – Write scope and the draft gate

- **Goal.** One rule for what a draft may touch, usable by a hook and by a script.
- **Files.** Changed `.claude/lib/adopt-marathon.ts`; `test/adopt-state.test.mjs` (second part).
- **Change.** `isDraftPath(path, glossaryPaths)`, `draftErrors(facts: DraftFacts): string[]` (D6),
  `appliedErrors(facts): string[]` (the anchor is closed, or still open for a `keepsOpen` option; `target` only as in
  D7). Changed `.claude/lib/adopt-questions.ts` (D8.9): `keepsOpen` in the option and its schema, refused without a
  hotspot anchor; `questionState` reads an applied `keepsOpen` answer as `applied`; Q-003 option B of the fixtures
  carries it.
- **Tests.** One failing case per rule: a source file, a test file, `context-map.md`, a story, `checks.yaml`, the
  root `AGENTS.md`; a `target` aggregate; an aggregate without a status; an accepted ADR; `HEAD` moved; a red
  validation; a report naming an ID the diff lacks. A package doc three directories deep passes.
- **Accepted when.** The hard rules of the brief each map to a named error text (asserted).

### Step 6 – `adopt-plan.ts` and `adopt-state.ts`

- **Goal.** The drafting run can be driven from a terminal, without an agent.
- **Files.** New `.claude/skills/adopt/scripts/adopt-plan.ts`, `adopt-state.ts`; changed
  `.claude/lib/adopt-marathon.ts` (the facts at the end of the file: git, the digest, scope resolution),
  `.claude/hooks/protect-files.ts`, `.claude/skills/marathon/scripts/marathon-state.ts` (`start-run` refuses while an
  adopt run is `running`, D8.7); `test/adopt-state.test.mjs` (third part), `test/protect-files.test.mjs`,
  `test/install.test.mjs` (the new files are installed and tracked).
- **Change.**

  ```
  adopt-state.ts start-run [--base <branch>] [--max-slices 4] [--max-questions 60] [--max-failures 2]
  adopt-state.ts plan                       stores the plan once, writes the scope files; exit 3 = nothing to adopt
  adopt-state.ts claim <slug>               the slice after NEXT; exit 3 = the run has to stop
  adopt-state.ts evidence <slug>            every lens file exists → the drafter may start
  adopt-state.ts slice <slug> drafted       checked against git and the store
  adopt-state.ts slice <slug> failed --reason <text>
  adopt-state.ts release <slug>
  adopt-state.ts resume
  adopt-state.ts answers-start
  adopt-state.ts finish [--reason <text>] [--pr <url>]
  adopt-state.ts status [--json]   ·   adopt-state.ts summary [--out <file>]
  adopt-plan.ts [--json]                    read-only
  ```

  Output lines as in the story marathon: `RUN`, `LIMITS`, `PLAN`, `CLAIMED`, `SCOPE`, `LENS`, `NEXT`, `THEN`, `STOP`,
  `LEFT`, `BLOCKED`, `CHECKOUT`, `EVIDENCE`, `CONTINUE`, `REPORT`, `COMMIT`, `RELEASED`, `SUPERSEDED`, `FINISHED`.
  `start-run` refuses: a running story marathon (`e.readMarathonState()`), an adopt run that is not finished, a dirty
  tree, a base that does not exist; it cuts `adopt/<date>` (`runName(now, taken, "adopt")`) and takes the lease. A
  broken state file is never overwritten; the last run is archived to `.claude/state/adopt-marathon/<run>.json`.
- **Tests.** In a temporary repository (the helper pattern of `test/marathon-state.test.mjs`): the whole drafting run
  without an agent – start, plan, claim, evidence files, a hand-made draft, merge (step 7 stubs the store with a
  fixture until then), commit, drafted; a red slice is parked and the run goes on; the second failure in a row exits
  3; the question limit exits 3; every `resume` line; refusals (dirty tree, a story marathon running, a second run);
  a broken state; a stale lock; the hand edit of the state and of the store is blocked. `marathon-state.ts start-run`
  is refused while an adopt run is `running` and not while one is `waiting` (in this test file – the story
  marathon's own tests stay unedited). `slice … failed` is refused until the draft is parked and the run branch is
  back at the start commit; the summary names the parked branch.
- **Accepted when.** `adopt-state.ts` is the only code that writes the state (a test greps the payload for other
  writers), and a run cut off at any sub-step resumes to the same end state.

### Step 7 – `adopt-questions.ts`, drafting half

- **Goal.** A drafter's report becomes questions, a store and a document.
- **Files.** New `.claude/skills/adopt/scripts/adopt-questions.ts`; `test/adopt-questions.test.mjs` (script part).
- **Change.** `merge <slug> [--revise]` (runs the gate, computes drafted/reused/builtOn from the diff, merges, writes
  the store and the document, moves the claim to `commit` through `adopt-state.ts`'s library call under the state
  lock), `render`, `check`, `list [--open] [--slice <slug>] [--json]`, `show Q-NNN`.
- **Tests.** Merge of a fixture report in a temporary repository; a second merge of the same slice changes nothing;
  a red gate exits 1 and writes nothing; `check` on a tampered document; `list --slice` is what a drafter of a later
  slice is given.
- **Accepted when.** After `merge` + commit + `slice drafted`, the store, the document and the state agree, and
  `git status` is clean.

### Step 8 – `adopt-draft.ts`, the lease, the guard and the caller

- **Goal.** One orchestrator and one drafter per run, enforced as in the story marathon.
- **Files.** New `.claude/skills/adopt/scripts/adopt-draft.ts`. Changed `.claude/hooks/marathon-guard.ts`,
  `.claude/hooks/metrics.ts`, `.claude/hooks/path-guard.ts` (mode `--draft`: asks `isDraftPath`),
  `.opencode/plugins/kataster/index.ts`. New `test/adopt-lease.test.mjs`; `test/marathon-lease.test.mjs` unedited.
- **Change.** `adopt-draft.ts start <slug> [--revise]` takes the worker lease (`takeWorker`, the slug in the place
  of the story); `adopt-draft.ts report <slug> --file <report.json>` checks the lease, validates the report, runs
  the gate, keeps the report with the tree digest under `.claude/state/adopt-marathon-reports/` and prints the
  summary. The guard reads both pairs of files. `--caller` is appended to every subcommand of `adopt-state.ts` and
  `adopt-questions.ts` and to `adopt-draft.ts start|report`.
- **Tests.** A resumed run supersedes the orchestrator and the drafter before it; the superseded drafter's `report`
  is refused and its tool calls are blocked; scheduling is blocked while an adopt run runs; the rewrite touches only
  a command that really runs; a `deny` or `ask` rule on `adopt-state.ts …` keeps the command as written
  (`ruleLostByRewrite` – checked: `lib/permission-rules.ts` needs no change, the test pins it); `path-guard.ts
  --draft` allows a package doc and blocks a source file.
- **Accepted when.** `test/marathon-lease.test.mjs` passes unedited – including the guard's message text.

### Step 9 – `adopt-questions.ts`, answers half

- **Goal.** `/adopt answers` has a script for every decision.
- **Files.** Changed `adopt-questions.ts`, `adopt-state.ts` (`finish` in the answers phase: with `--pr` the run is
  `finished`; without it and with drafted slices left it goes back to `waiting`; it prints `PR` when every slice is
  adopted and `ASK` – open the pull request now or go on later – when not, D8.3); new `test/adopt-answers.test.mjs`.
- **Change.**

  ```
  adopt-questions.ts sync                    parse + validate + record the answers; prints ANSWERED / TALK / OPEN / NEXT
  adopt-questions.ts applied Q-NNN [Q-NNN …] [--also <id|term:word>,…]
                                             several IDs only when all are `accept`; diffs, checks the anchors,
                                             records the changed set, marks REVISE and RECHECK, renders
  adopt-questions.ts revise-next             REVISE <slug> + the revise.json it wrote, or NONE
  adopt-questions.ts add --file <json>       a question from the live round (the shape of a report question)
  adopt-questions.ts frontier                what the live round has to ask: talk, new, recheck, unapplied free answers
  adopt-questions.ts closable                slices without an open question and without a revise mark
  adopt-questions.ts adopted <slug>          checked: the map says adopted, the slice report exists, no open question
  ```

- **Tests.** The example of section 4.2 end to end in a temporary repository: `sync` prints the four lines shown there;
  Q-002 accepted → anchor closed, nothing marked; Q-001 option B → the ADR is rejected and exactly `order` is marked
  (it lists Q-001 in `builtOn`); a rename applied for Q-002 with option B marks `billing` and rechecks its applied
  question; `applied` with an open anchor exits 1; a batch with a non-accept answer exits 2; `closable`
  after everything of one slice is closed; `adopted` refuses while the map does not say so; a second `/adopt
  answers` pass picks up only what is open; `finish` after a pass with a drafted slice left prints `ASK` and leaves
  the run `waiting`, `finish --pr` ends it and names the slices that stay drafted.
- **Accepted when.** No step of the answers flow needs the model to decide *which* slice is revised, *which* question
  is asked live or *whether* a slice may be finished – a test drives the flow with hand-made edits only.

### Step 10 – The agents

- **Goal.** `slice-drafter` in both harnesses; analysts can file their report.
- **Files.** New `.claude/agents/slice-drafter.md`, `.opencode/agents/slice-drafter.md`. Changed
  `.claude/agents/repo-analyst.md`, `.opencode/agents/repo-analyst.md` (D8.1), `test/agent-settings.test.mjs`
  (`SHIPPED`), `test/base-load.test.mjs` (count), `test/install.test.mjs`.
- **Change.** The drafter's prompt is short, like `story-worker.md`: `adopt-draft.ts start`, read `SKILL.md`
  (Phase 3 and *Rules for the draft*) and `DRAFT.md`, the last message is the summary. Frontmatter as in D6.
  Description, identical in both, under 200 characters and without `: `:
  *"Marathon drafter – drafts one planned slice from the analysts' reports, turns every uncertainty into a question
  with evidence, returns a JSON summary. Started only by /adopt --marathon; no subagents."*
- **Tests.** Both harnesses carry the same description; model and effort are pinned; `repo-analyst` may write below
  `.kataster/adopt/` and nowhere else, in both harnesses, and its prompt still says it never writes anything
  else; the Claude Code hook line and
  the OpenCode `edit` rules describe the same scope as `isDraftPath` (a table of paths is run against both).
- **Accepted when.** A path table (20 paths) gives the same verdict from `isDraftPath`, from `path-guard.ts --draft`
  and from the OpenCode rules.

### Step 11 – Skill texts: the marathon

- **Goal.** `/adopt --marathon` and `/adopt --marathon resume` in one text for both harnesses.
- **Files.** New `adopt/MARATHON.md`, `adopt/RESUME.md`, `adopt/DRAFT.md`. Changed `adopt/SKILL.md` (frontmatter
  `description` and `argument-hint`; a routing paragraph after *Scope*: `--marathon` → `MARATHON.md`, `answers` →
  `ANSWERS.md`, `--stories` is refused with `--marathon`; one clause in Phase 1: files named `questions-…` in
  `docs/domain/adoption/` belong to a marathon run), `.opencode/commands/adopt.md` (description),
  `test/skill-size.test.mjs`.
- **Change.** `MARATHON.md`: setup (clean tree, default branch, up to date, `start-run`, `repo-map.ts`, commit,
  `plan`), the loop (claim → analysts in one message, each with its lens, `scope.json` and its evidence file →
  `evidence` → drafter → the summary → `merge` → commit → `slice drafted`; a red gate or `blocked` → park, `slice
  failed`), the end (`render`, `finish`, the summary to the user – drafted, failed, left and why, questions by
  impact, the first five to answer; no push, no pull request). Harness differences for starting agents: one line
  pointing at `.claude/skills/marathon/HARNESS.md`. `DRAFT.md`: what differs from Phase 3 without a user – draft
  what you recommend, every uncertainty is a question, the question rules of D6, what is not yours (root
  `AGENTS.md`, rules, tests, checks, stories, the target map), the report. No decision in the text that a script
  makes; exit 3 means the run stops.
- **Tests.** `LIMITS.adopt = { "SKILL.md": 3550, "*": 1200 }` (today 3,423 words); the named-files test and the
  install/upgrade test cover `adopt` (its regex names the skills – extended); the hard rules of the brief are each
  found in `SKILL.md` + `MARATHON.md` + `DRAFT.md` (the pattern of the worker-rules test); the texts name only
  commands the scripts have (a test runs every `adopt-*.ts <command>` it finds with `--help`).
- **Accepted when.** The single-slice path of `SKILL.md` differs from `main` only in the frontmatter, the routing
  paragraph and the Phase 1 clause (asserted with a diff against a fixture of the phases).

### Step 12 – Skill text: `/adopt answers`

- **Goal.** The answers flow of the brief, steps 1–6.
- **Files.** New `adopt/ANSWERS.md`; `test/skill-size.test.mjs` (rules of the answers flow).
- **Change.** `answers-start` → `sync` → apply in the printed order (accepted ones per slice in one batch, every
  other answer alone; each followed by `applied` and a commit) → `revise-next` until `NONE` (drafter in revise mode)
  → the live round over `frontier` with the `grilling` skill; every answer is written into the document's answer
  line and goes the same way (`sync`, apply, `applied`) → `closable`: Phases 5, 6 and 7 of `SKILL.md`,
  `repo-map.ts --adopt…`, `adopted`, commit → the validators → `finish`: every slice adopted → push, the pull
  request, `finish --pr`; slices still drafted → ask the user once whether to open it now or go on later (D8.3).
- **Tests.** The text names every command of step 9 and Phases 5–7; `target` appears only with "the user chose it".
- **Accepted when.** A dry run of the text against the fixture of step 9 needs no command the text does not name.

### Step 13 – Documentation

- **Files.** `guide/brownfield.md` (a section *Adopting several slices unattended*: the two commands, the document,
  the answer forms, what the run never does), `README.md` (command list; the agent table; *Permissions for an
  unattended run*: the drafting run needs `git add`, `git commit` and `git switch` and no push at all; the push of
  `adopt/*` belongs to the attended `/adopt answers`), `CHANGELOG.md`
  (Unreleased), `AGENTS.md` (one bullet *Adopt marathon* in the workflow contract: the two data files and their
  only writers, the gate, the ripple rule, that nothing commits inside a script), `templates/docs/workflow.md` if it
  lists the commands.
- **Tests.** `test/base-load.test.mjs` (the installed `AGENTS.md` block keeps its size – the bullet goes into this
  repository's `AGENTS.md`, not into the block, D8.6); the README table matches
  `test/agent-settings.test.mjs`.
- **Accepted when.** Every command and file name in the docs exists (the existing link/name checks plus the
  `--help` test of step 11).

## 6. Conflicts with the brief

- **C1 – Analysts cannot write files.** The brief wants their reports "under the git-ignored `.kataster/`, not into
  the orchestrator's context". `repo-analyst` is read-only by contract and by permission (`tools: Read, Glob, Grep,
  Bash`; OpenCode `edit * deny`; its prompt: *"You never write."*). Somebody has to write the file.
  Decided: the analyst writes its own report below `.kataster/adopt/` and nothing else (D8.1).
- **C2 – "Reset to its start commit" needs commands the project tells users to deny.** The README's table for
  unattended runs lists `git reset --hard` and `git clean` under *Deny*. Doing the reset inside `adopt-state.ts`
  would get around such a rule through the pre-approved script path. The plan parks the failed draft instead:
  `git switch -c adopt/<run>-failed-<slug>`, `git add -A`, `git commit`, `git switch adopt/<run>` – the run branch
  is back at the start commit, the failed draft is kept for the user (as a failed story's branch is), and only
  commands of the *Allow* column are used (D8.2).
- **C3 – The map has no edges between concept clusters.** The brief: "the repository map already has the edges
  (internal dependencies, consumers, adoption ranking, concept clusters)". A `SliceSuggestion` has name, terms,
  tables, files, packages, layers and a score – no dependencies. For a layered repository the planner must compute
  them; `importGraph` in `lib/slices.ts` reads JS/TS imports only (relative ones and `tsconfig` aliases). For other languages the order of
  clusters falls back to score and name – deterministic, but not by dependency (D8.4).
- **C4 – There are no `.opencode/` copies of skill prose.** Skills exist once, in `.claude/skills/`;
  `.opencode/commands/adopt.md` only loads the skill. Only the agent file is duplicated. Nothing to decide – the
  plan follows the repository.
- **C5 – "One file in `docs/domain/adoption/`".** Two things: (a) the plan writes two files, the store and the
  document (D1) – the user works with one; (b) the single-slice flow finds earlier slices with `ls
  docs/domain/adoption/` and expects `<date>-<slug>.md`. The names `questions-<run>.*` do not match that pattern,
  and Phase 1 gets one clause saying so – a text change to the single-slice flow that is not "moving text into
  on-demand files".
- **C6 – "Budget in tokens/USD" cannot be taken over.** The story marathon's budget is the sum of the story metrics
  of the run's stories (`runUsage` → `buildReport({ stories })`); metric targets are `ST-NNN` or `feature:<slug>`.
  An adopt run has neither, and nothing in `/adopt` marks a phase today. Decided: no budget in the first version
  (D8.5) – the one point where the plan delivers less than the brief names.
- **C7 – "Reuse instead of copying" and "do not change the story marathon" pull against each other.** `runName`
  hard-codes `marathon/`, `writeJson` is private, the lock and lease errors name `marathon-state.ts`, the guard and
  the caller rewrite name fixed files and scripts. Reuse means editing `lib/marathon.ts`, `lib/lease.ts`,
  `hooks/marathon-guard.ts`, `hooks/metrics.ts`, `hooks/protect-files.ts` and the OpenCode plugin (D4). The plan
  reads the brief as "no change in behaviour" and makes the unedited story-marathon tests the proof; D8.7 is the
  one exception.
- **C8 – The refusal is one-sided.** "Refuse if a story marathon … is active" is implemented in `adopt-state.ts`.
  The reverse – `marathon-state.ts start-run` while an adopt run is `running` – is a new refusal in the story
  marathon. Decided: it is added, for `running` only (D8.7).
- **C9 – "Never `target`" and "`target` only when the user chose it"** read as a contradiction and are not: the
  first is a hard rule of the drafting run (enforced by the gate), the second belongs to `/adopt answers` (D7).
  Stated here because the plan enforces them in two different places.
- **C10 – When the pull request is opened is not determined.** Step 6 of `/adopt answers` opens it; the next
  sentence says the command "can run several times". Whether a second pass pushes to an open pull request, and what
  happens to slices that are still drafted when the user merges, is not in the brief. Decided in D8.3.
- **C11 – Phase 3 of the brief is narrower than Phase 3 of `SKILL.md`.** The skill's Phase 3 also writes hard
  conventions into the root `AGENTS.md` and path rules into `.claude/rules/`. The plan leaves both to `/adopt
  answers` (D6) – a hard convention is a confirmed rule.
- **C12 – Size.** The brief gives `adopt/SKILL.md` as ~3,350 words; it has 3,423. `test/skill-size.test.mjs` has no
  entry for `adopt`, and two of its tests name `implement` and `marathon` in a regular expression – they are
  extended, not only given a limit.

## 7. Risks

Nothing is left for the user to decide before the work starts (D8). What the first real runs have to show:

- **Question quality is not testable by a script.** The gate checks that a question has evidence, options and a
  recommendation – not that it is the right question or that the evidence supports it. The first real runs decide
  whether `DRAFT.md` is good enough; the document should be read critically before the format is called stable.
- **The changed set can be too narrow.** A meaning that shifts without a rename (a reworded definition, a changed
  invariant) marks nobody (D3). `--also` is the answer, and it depends on the session noticing. If real runs show
  missed revisions, the first lever is to count `invariants` for aggregates.
- **`reused.terms` is a word match.** A common word that is also a term ("Order" in "in order to") over-marks slices
  – the safe direction, at the cost of revisions that change nothing.
- **Drafts on drafts stay drafts on drafts.** Order, traceability and the limit bound the damage of a wrong
  upstream term; they do not prevent the drafter of slice 3 from reading slice 1's unconfirmed terms as language.
  `DRAFT.md` has to say that a reused term with an open question is a spelling, and the drafter has to list the
  question in `builtOn` – the computed part of `builtOn` is the net under that.
- **Nested permissions in `dontAsk` mode.** The drafter needs `Write`/`Edit` allowed project-wide (the README's
  advice for unattended runs) and runs only pre-approved scripts; the analyst's write (D8.1) is new. Neither has
  been run in `dontAsk` mode yet – the first unattended run is the test, in both harnesses.
- **Mixed repositories.** A monorepo with real domain packages *and* one layered application is planned as
  "layered" (clusters plus libraries); its domain packages outside the clusters are not units. Step 1 has a fixture
  for it and lists them under `left`; whether that is the right cut shows on a real repository.
- **Two commits per answer.** One commit per non-accept answer keeps the changed set attributable and makes the
  run branch's history long. The pull request squashes it; a project that merges without squashing gets the noise.
- **Leftover drafts end in a document nobody maintains.** A slice that is still drafted when its run is merged is
  finished with the single-slice `/adopt <scope>` (D8.3); its open questions stay in the finished run's document
  and store. Their hotspots are still the source of truth, so nothing is lost – but the document then lists
  questions that are answered elsewhere. If that happens in practice, carrying them into the next run is the fix.
- **A run has no cost limit yet** (D8.5). Four slices with three analysts and a drafter each is the default's upper
  bound; the first runs should be read with `story-metrics.ts report` and the sessions' unassigned pots before
  anyone raises `--max-slices`.
