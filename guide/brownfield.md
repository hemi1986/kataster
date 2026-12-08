# Brownfield: adopting an existing repository

The repository already works. The goal is not a rewrite and not a documentation exercise – it is to recover the
domain the code encodes, in the user's language, and then decide what to build next.

```bash
npx kataster init --brownfield
# in the harness
/adopt                      # map the repository, then choose a slice
/adopt apps/billing         # adopt one package
/adopt libs/shared-kernel   # adopt a shared library
/adopt --cluster order      # adopt a concept across api/, services/, repositories/
/adopt --table orders       # start from a table and resolve the layers behind it
/adopt --route "POST /orders"  # start from an entry point
/adopt --marathon           # draft several slices without you, collect the questions
/adopt answers              # apply what you answered, finish the slices
```

## Adopt in slices, not in one pass

A monorepo with eighty packages cannot be understood in one session. `/adopt` therefore works in two levels:

1. **Repository map** – deterministic, no questions: which build tool drives the repository, where the packages
   are, how they depend on each other, which ones change most.
2. **One slice** – one domain plus at most one shared library. Deep evidence, grilling, package docs, checks.
   Then the next slice in a later session – or let [an adopt marathon](#adopting-several-slices-unattended) draft
   several and answer their questions afterwards.

The map is generated from manifests, source files and git history:

- `docs/architecture/repo-map.json` – packages, paths, kinds, roles, internal dependencies, consumers, adoption
  ranking, concept-slice suggestions
- `docs/architecture/repo-map.md` – the same as a readable map, plus dependency edges and a suggested first slice
- the **repository block in `AGENTS.md`** – tooling, layout, commands, adopted slices
- `.claude/project.json` → `repo.tooling` – Nx, Turborepo, Bazel, pnpm/npm/yarn workspaces, Go, Cargo, Gradle, Maven

The map is facts, not domain. It says where code lives, never what a word means.

In a layered repository (`api/`, `services/`, `repositories/`, `utils/`) a package is not a domain. The map marks
generic packages as **layer packages** and clusters files by shared concept stems and tables. A domain such as
“order” shows up as an `order` slice across all layers; `slice.ts` resolves the candidate files from a cluster, a
table, a route, an event ID, a glob or a term. The resolver is evidence – you confirm the scope.

## What `/adopt` does

### 1. Chooses the slice with you

The ranking weighs recent churn, fan-in and kind – not size. The suggested slice is usually one domain plus the
shared library it uses most. You can pick another; the rule stays: **one domain, at most one shared library**.

A simple repository without monorepo tooling is one slice – then the whole repository is in scope.

### 2. Reads before it analyses

`CONTEXT.md`, `docs/`, `README*`, `AGENTS.md`/`CLAUDE.md`, existing ADRs. Existing documentation is **primary
evidence** and outranks inference from code. Contradictions between docs and code are findings.

### 3. Dispatches read-only analysts for the slice

A monorepo gets three lenses:

| Lens | Typical evidence |
|---|---|
| Structure, data and entry points | manifests, entry points, schema, migrations, enums, external services, jobs, the slice's dependencies and consumers |
| Language, behaviour and tests | types, routes, UI texts, errors, validations, permissions, tests as executable specifications |
| Architecture, dependencies and history | layering and import direction from the repo map, build tooling, config that encodes a decision, `git log` hotspots |

A small repository without monorepo tooling gets the five classic lenses: structure and stack, domain language,
data and integrations, behaviour and tests, history and decisions.

For a concept slice, the analysts receive the confirmed file list from `slice.ts`, not only a package path. They
report facts inside that scope; widening the slice is the user's decision, not theirs.

Each analyst returns facts with `path:line`, candidate vocabulary, candidate events/commands/read models,
contradictions, and questions with a recommended answer. Confidence is `high`, `medium` or `low`.

### 4. Drafts the slice

- `CONTEXT.md` – the slice's terms, competing spellings under `_Avoid_`
- `docs/domain/events.yaml` – 10–25 candidate events, commands, actors, read models, flows, hotspots. Each
  aggregate is `as-is` with evidence (table, service method, path) or `unresolved` with an open hotspot – never
  an invented `target`
- `docs/domain/context-map.as-is.md` (recovered boundaries, with evidence) and
  `docs/architecture/data-model.md` (as-is). The target map `docs/domain/context-map.md` is read, never written
  here; if it does not exist yet, the gap register says “target not decided”.
- `docs/engineering/conventions.md` – how the code actually works today, including the monorepo tooling
- `docs/adr/` – de-facto decisions worth recording (`status: proposed`)
- **domain docs, by scope** – a real domain package gets `<package>/AGENTS.md` plus `<package>/CLAUDE.md` from
  `package-doc.ts <path>`; a cross-cutting concept slice gets `.claude/rules/<context>.md` with `paths:` from
  `slice-doc.ts <slug> --context BC-… --paths "…"`. One mechanism per scope, never both.

Everything uncertain is marked. The draft is a proposal, not a verdict.

### 5. Grills you against the draft

This is the core. Rounds of numbered questions on the frontier, each with a recommended answer:

> **Q1 – One concept, three names.** You call it `Order`, `Purchase` and `Checkout` in three places
> (`src/orders/*`, `src/api/checkout.ts`, `messages/en.json`). Is it one concept, and which is the domain word?
>
> ➡️ One concept, "Order"; `Checkout` is the UI action, `Purchase` should be avoided.

Answers update `CONTEXT.md`, `events.yaml` and the package's `AGENTS.md` immediately. Resolved hotspots get a
resolution; new uncertainty becomes a new hotspot.

### 6. Builds the safety net

For every confirmed hard rule, choose the cheapest deterministic enforcement: type system, lint/boundary check,
architecture or characterization test, hook, or documentation only. Brownfield checks start **report-only** with a
baseline of existing violations; only new violations fail. A hook that is red on day one gets switched off.

`/adopt` may add characterization tests and tooling. It never changes production code, and it never writes a test
that fails on existing behaviour – that would be a story.

The same net carries into `/implement`: `characterize.ts --story ST-NNN` names the affected source files and the
tests it can find. A path with no test for the behaviour that is about to change gets a characterization test
first – current behaviour pinned, green on unchanged code, committed separately, then the story's red → green loop.
If the current behaviour contradicts the story, the story goes back to `review`; the test is not bent to fit.

### 7. Records the gap – stories only on request

| Class | Default |
|---|---|
| Exists and is intended | Documentation (data model, as-is context map) – no action |
| Exists but contradicts the model | Candidate in the gap register |
| Missing | Candidate in the gap register |
| Dead | Candidate: removal or an explicit "leave it" |

**The first adoption pass creates no stories.** It records the gap in the slice's report (`docs/domain/adoption/<date>-<slice>.md`) and
`docs/domain/gap-register.md` (one generated row per `as-is`/`unresolved` aggregate, with the as-is and target
context links), and open questions in `OPEN_QUESTIONS.md`, so the model can be reviewed before anyone commits to
work. Only `/adopt <scope> --stories` (or an explicit "turn these into stories") turns the selected gaps into
stories in the main session (spec engineer, spec linter gate).

**Behaviour that already works does not become a story.** That turns the backlog into a description of the past.

### 8. Writes the report and marks the slice adopted

`docs/domain/adoption/<YYYY-MM-DD>-<slice>.md` (one file per slice, never read again by the next one): scope, map and slice, facts, confirmed model, package docs, contradictions, rules
and checks, gaps, what was deliberately left alone, open hotspots, next slice.

```bash
# a real domain package
node .claude/skills/adopt/scripts/repo-map.ts --adopt apps/billing
# a concept slice across layers
node .claude/skills/adopt/scripts/repo-map.ts --adopt-slice order
```

The next session sees the progress in `AGENTS.md` and the map, and starts the next slice with
`/adopt <scope>`.

## Adopting several slices unattended

> **Experimental.** One real run so far (Claude Code, two package slices of a monorepo: about 20 minutes and, at list
> prices, roughly 10 USD per slice for the drafting); concept slices and OpenCode have not run unattended yet. There is no cost or token budget:
> the slice limit and the question limit are what bound a run. Read the first questions document critically – a
> script checks that a question has evidence, options and a recommendation, not that it is the right question.

A single-slice `/adopt` needs you for the whole session, because the grilling sits in the middle of it. The adopt
marathon takes the two apart: it drafts first and asks in a document that you answer when you have the time.

```bash
/adopt --marathon           # up to 4 slices, on the branch adopt/<date>; nothing is pushed
/adopt --marathon resume    # go on with a drafting run that was cut off – also from the other harness
/adopt answers              # apply what you answered; run it as often as you like
```

Options of `/adopt --marathon`: `--max-slices 4`, `--max-questions 60`, `--max-failures 2`, `--base <branch>`.
`--stories` is refused. A run starts from a clean, up-to-date default branch, and not while a story marathon runs or
an earlier adopt run is unfinished. For a run you leave alone, set up
[the permissions](../README.md#permissions-for-an-unattended-run) first.

### The drafting run

1. **Plan.** A script, not the model, orders the slices from the repository map: upstream first, concept clusters in
   a layered repository, a shared library with a single consumer together with that consumer. A unit that is too
   large or has no files is left to you – a package with more than 200 files is planned as its concepts instead
   (see [Monorepos](../README.md#monorepos)), after what the package keeps besides them. Tooling (a package every consumer lists as a dev dependency only) and
   whatever `adopt.skip` in `.claude/project.json` names are left out on purpose: shared infrastructure such as
   logging or configuration comes first otherwise, because everything depends on it. Check the plan with
   `node .claude/skills/adopt/scripts/adopt-plan.ts` before you start a run. Where the dependencies cannot be read (clusters of a language other than
   JavaScript or TypeScript; Maven, Gradle, Bazel, `setup.py` and `Gemfile` packages), the order is by score and name
   and the plan says so.
2. **Per slice.** The `repo-analyst` subagents file their reports under `.kataster/adopt/`, a `slice-drafter` writes
   the draft of step 4 above from them, and the run commits it as `adopt <slug>: draft`. Where `/adopt` would ask
   you, the drafter drafts what it recommends and files a question.
3. **Stop.** After the slice limit, when the question limit is reached (checked between slices), after two failed
   slices in a row, or when nothing is left. A slice that depends on a failed one is not drafted.

A slice **fails** when an analyst's report stays missing, or its drafter is blocked, hands in no report or breaks
the draft gate (a file outside the documents of a draft, a `target` aggregate, a moved `HEAD`, a red
`validate-events.ts`, …). What was drafted is parked on `adopt/<run>-failed-<slug>`, the run branch goes back to where
the slice started, and the summary names the command that deletes the parked branch. Nothing is reset or cleaned.

The run ends with a summary and waits on its branch. Its slices are **drafted**, not adopted.

### The questions document

`docs/domain/adoption/questions-<run>.md`, one block per question:

```markdown
### Q-003 · boundary · slice `order` · impact 6

**Does an order own its lines, or are order lines changed on their own?**

Evidence
- `src/repositories/orderRepository.ts:44` – `save(order)` writes both tables in one transaction
- `src/api/orderLines.ts:19` – `PATCH /order-lines/:id` changes one line without loading the order

Recommended: **A**

Options
- **A** – The order owns its lines.
  → The draft stays as it is.
- **B** – Unclear for now.
  → No story on this aggregate can become ready until it is decided.

…

**Answer:**
```

| You write after `**Answer:**` | What it means |
|---|---|
| `ok`, `yes` or `y` | accept the recommendation – the draft already says it |
| a letter (`B`) | that option |
| `talk`, or `talk: <note>` | ask me live |
| anything else | your own answer |
| nothing | stays open |

Only what stands after `**Answer:**` is read; everything else is generated again. The accept words are English
whatever the artifact language. Questions are sorted by **impact** (other slices that depend on the answer, then
questions that come after it, then elements named), and never before a question they come after. An option "still
unclear" closes the question and leaves its hotspot open. The `.json` file next to the document is its source – do
not edit it.

What the code does wrong or untidily – a defect, lint or test gaps, a fake in production code – is no question: the
drafter lists it under **Findings** at the end of the document, per slice, with its evidence. Nothing there needs an
answer; take what matters into your backlog.

### `/adopt answers`

Run it on the run branch, in a session you attend. It

1. records the answers and applies them, committing as it goes;
2. has the `slice-drafter` **revise** the drafts that stood on a changed answer: slices that built on a question
   whose answer changes the draft, and slices that use a renamed or removed ID or term. What changed is computed from
   the diff, plus what the session adds for a shift of meaning;
3. grills you briefly on what the document could not settle: `talk`, answers that need a follow-up or contradict
   each other, new questions, and applied answers whose basis moved. An aggregate becomes `target` only when you
   choose that;
4. finishes every slice with no open question – safety net, gap register, report, marked adopted (steps 6 to 8
   above);
5. opens the pull request when every slice of the run is adopted. Otherwise it asks once: open it now, or go on
   later with `/adopt answers`. You merge.

A revision that is blocked or does not pass the gate is **set aside** (`adopt-questions.ts revise-skip`): its files
are parked on `adopt/<run>-failed-<slug>-revision`, the slice stays drafted, and the next pass tries again.

A slice that is still drafted when you merge stays a draft: finish it with a single-slice `/adopt <scope>` (the
summary names the command). A later marathon does not plan it again, and its questions stay in the old document. A
waiting run that nobody will answer ends with `adopt-state.ts finish --reason "<why>"`; nothing is deleted.

### What a marathon never does

No production code. While drafting also no tests, no checks, no stories, no hard conventions in the root `AGENTS.md`,
no push and no pull request. It never writes `docs/domain/context-map.md` (the target), and an aggregate it drafts is
`as-is` or `unresolved`. A slice is still one concept or domain plus at most one shared library.

### Known limits

- **A `SKILL.md` you edited** (`.claude/skills/adopt/SKILL.md`) is kept by `kataster upgrade` and does not route
  `--marathon` or `answers` – merge the new paragraph *A marathon run* into it, or take the shipped file with
  `upgrade --force`. The same upgrade rule keeps an edited `repo-analyst` agent, which then cannot file its report.
- **Claude Code, `dontAsk` mode:** `.claude/` is a protected path – no edit tool may write there, whatever the allow
  rules say. The drafter fills the document of a concept slice (`.claude/rules/<slug>.md`) in its work directory, and
  `slice-doc.ts --from` writes it. See [the permissions](../README.md#permissions-for-an-unattended-run).
- **OpenCode and `glossary`:** the drafter's write rules name the glossary files. After changing `glossary` in
  `.claude/project.json`, run `kataster upgrade`; `doctor` does not warn.
- **A meaning that shifts without a rename** (a reworded definition, a changed invariant) does not show in the diff:
  only the slices that built on the question are revised, unless the answering session adds the element.

## What lives where

| File | Loaded | Contains |
|---|---|---|
| `AGENTS.md` (root) | every session | repository structure, commands, hard conventions, links – **no domain** |
| `<package>/AGENTS.md` | when working in that package | purpose, key entities or public API, interfaces, pitfalls, boundaries |
| `<package>/CLAUDE.md` | same, for Claude Code | one line: `@AGENTS.md` |
| `<group>/AGENTS.md` | when working under that group | rules for a whole group, e.g. `libs/**` – plus `<group>/CLAUDE.md` |
| `.claude/rules/*.md` | when a matching file is touched (both harnesses) | path-scoped rules for patterns a directory cannot express |
| `docs/architecture/boundaries.yaml` | on demand / on check | allowed and forbidden dependency edges (first match wins) |
| `docs/architecture/boundaries.baseline.json` | on check | existing violations, so only new ones fail |
| `docs/engineering/checks.yaml` | on check | what runs at edit time and at Stop/CI |
| `docs/architecture/repo-map.md` | on demand | generated map: packages, edges, consumers, ranking |
| `CONTEXT.md` | every session | the domain language |
| `docs/domain/context-map.md` | on demand | **target** contexts and relationships |
| `docs/domain/context-map.as-is.md` | on demand | **as-is** snapshot recovered by `/adopt`, with evidence |
| `docs/domain/gap-register.md` | on demand | generated as-is ↔ target rows and the user's decisions |
| `docs/domain/adoption/questions-<run>.md` (+ `.json`) | on demand | the questions of an adopt marathon; you write the answers |

Nested `AGENTS.md` is loaded on demand by OpenCode; Claude Code loads the nested `CLAUDE.md` when it reads or
edits a file there. That is why every package gets both files.

## Monorepos and shared libraries

The detected tool is used, not re-implemented:

| Tool | One package | Affected only |
|---|---|---|
| Nx | `nx run <project>:test` | `nx affected -t test` |
| Turborepo | `turbo run test --filter=<package>` | `turbo run test --filter='...[HEAD^1]'` |
| Bazel | `bazel test //<package>/...` | – (query at work time) |
| pnpm | `pnpm --filter <package> test` | `pnpm -r --filter '...[HEAD^1]' test` |
| npm/yarn workspaces | `npm run test --workspace <package>` / `yarn workspace <package> test` | – |
| Go / Cargo / Gradle / Maven | language-specific, in the package doc | – |

When a shared library changes, its consumers from the map are the first thing to check; run their tests or the
affected set. The library's `AGENTS.md` records its public API, consumers and compatibility rules.

The map asks the build tool for its own graph and stores it as an optional `toolGraph` next to the manifest
graph – Turborepo via `turbo run <task> --dry=json`, Nx via `nx graph --file=<temp>`, Bazel from the `deps`
attributes in `BUILD`/`BUILD.bazel`. The fast loop then uses it:

```bash
# which packages are affected by these files, including shared-library dependents?
node .claude/skills/implement/scripts/affected.ts --changed libs/shared-kernel/src/index.ts

# or against a base ref; the tool's native affected filter is emitted
node .claude/skills/implement/scripts/affected.ts --base origin/main

# execute the printed command
node .claude/skills/implement/scripts/affected.ts --changed apps/billing/src/index.ts --run
```

The output is a native command: Turborepo gets `turbo run test --filter=…`, Nx `nx run-many -p …` or
`nx affected`, Bazel `bazel test //pkg/...`, and so on. Nx project names are resolved from the graph, so
`billing` and `@acme/billing` do not have to match. If the tool is not installed (or does not answer), the
manifest graph is used instead – the workflow never depends on the tool being present.

## Rules, boundaries and checks

Confirmed architecture rules become deterministic, not prose:

```bash
node .claude/skills/adopt/scripts/boundary-check.ts --init
# edit docs/architecture/boundaries.yaml with the rules the user confirmed
node .claude/skills/adopt/scripts/boundary-check.ts --update-baseline
node .claude/skills/adopt/scripts/boundary-check.ts
```

`boundaries.yaml` holds edges, not stories:

```yaml
version: 1
engine: auto          # scan JS/TS imports, or command for your own tool
command: ""
rules:
  - id: shared-libs-are-leaves
    from: "libs/**"
    to: ["apps/**", "services/**"]
    effect: deny
    reason: "Shared libraries never import applications or services."
```

Rules are evaluated in order; the first matching `from` → `to` pair decides, no match means allow. The `scan`
engine reads JS/TS imports; `command` runs dependency-cruiser, Nx module boundaries, Bazel, ArchUnit,
import-linter or your own script and ratchets its failure output.

**Baseline/ratchet:** `--update-baseline` freezes what already exists. After that only new violations fail, so a
brownfield repository is green on day one and the baseline shrinks over time. The checks are wired once through
`project-check.ts`; `docs/engineering/checks.yaml` decides which check runs at edit time (changed file only) and
which at Stop/CI.

Path-scoped rules that a directory cannot express get a file with `paths:`:

```bash
node .claude/skills/adopt/scripts/rule-doc.ts libs-shared --paths "libs/**" --title "Shared libraries"
```

A rule for a whole directory belongs in `<dir>/AGENTS.md` (plus its one-line `CLAUDE.md`) – that is the mechanism
both harnesses load on demand. Path-scoped rules are read natively by Claude Code; in OpenCode the plugin attaches
the matching rule as session context as soon as a file under its globs is read or written.

## Rules that make adoption work

- **Adopt in slices.** One bounded context completely beats the whole repository shallowly.
- **Code names are evidence, not language.** `OrderService.place()` suggests "Order placed"; the user decides.
- **Never change production code.** The output is language, model, decisions, docs and checks.
- **An 80% confirmed model with 20% hotspots beats a 100% invented one.**
- **The user owns the language.** Propose a better word; don't rename the domain alone.
- **The root `AGENTS.md` stays free of domain.** Structure and commands only.

## After adoption

```bash
git diff                    # only CONTEXT.md, docs/, package docs and tooling changed
/adopt <next>               # next slice
/adopt <scope> --stories    # turn the selected gaps into stories, when you want a backlog
/feature <idea | ticket>    # next work, now that the domain has a language
/shape <large idea>         # new service/context/migration: placement, impact, slices, cost range
/implement                  # once a story is ready
```

With a tracker (`backlog.provider` = `github` or `jira`), pull before adopting or reviewing and push the derived
stories afterwards. The tracker is the source of truth; `docs/stories/` is the mirror.
