# Kataster

**An agent workflow for domain-driven discovery and delivery.** Drop it into a repository, and the agent builds the
domain with you – by grilling, not by guessing – then carries it through stories, test-first implementation and
review.

The name is the German word for the official register of land parcels and their boundaries – a map that is
maintained, not invented. The domain model is that register: bounded contexts are the parcels, the glossary and the
data model are the entries, and nothing goes in without evidence.

Works in two situations:

- **Brownfield** – the repository already has code. `/adopt` analyses code, docs, tests, schema and git history,
  drafts the domain model with evidence, and grills you to correct it. No rewrite, no invented domain.
- **Greenfield** – nothing but an idea. `/bootstrap` grills the vision, runs an event storming, builds contexts,
  aggregates, the data model and the ADRs, and derives the foundation stories and first vertical slice.

The same workflow then handles every large idea (`/shape`), every feature (`/feature`), every story review
(`/review-stories`), implementation (`/implement`) and backlog care (`/groom-backlog`, `/retro`). Several stories in a row,
without you, are built by `kataster staffellauf` in a terminal of your own (see *Unattended runs* below).

```bash
npx kataster init
```

That is the whole installation. It writes `.claude/`, `.opencode/`, `AGENTS.md` and a `docs/` skeleton into the
current repository, detects the stack, and asks four questions – the last one is whether stories stay local or live
in GitHub Issues or Jira (and if so, for the project or repository).

---

## Why this exists

Agents are good at writing code and bad at knowing what the words mean. A repository without a domain model produces
code that is locally plausible and globally inconsistent: three names for one concept, rules enforced only in the UI,
features nobody can place. Kataster makes the domain a first-class artifact – glossary, events, contexts,
aggregates, invariants – and makes the agent earn every statement in it from the user or from evidence.

Two rules run through everything:

1. **Facts are the agent's job, decisions are the user's.** The agent looks things up; it never invents a domain
   term, a rule or a boundary.
2. **The user confirms, the agent writes.** Grilling works in rounds on the *frontier*: every question whose
   prerequisites are settled, each with a recommended answer. Nothing is assumed silently.

## Requirements

- Node.js **22.18+** (the tooling runs TypeScript directly, no build step)
- Git
- An agent harness: **OpenCode** or **Claude Code**
- Optional: `gh` for pull requests and a GitHub Issues backlog, the `mcp-atlassian` MCP server for a Jira backlog,
  a preview provider (Vercel, Netlify, …) for acceptance testing

## Quick start

```bash
# existing repository
npx kataster init --brownfield
# new project
npx kataster init --greenfield
# stories in GitHub Issues or Jira
npx kataster init --backlog github --github-repo acme/shop
npx kataster init --backlog jira --jira-project PROJ
```

Then open the repository in your agent harness and run `/adopt` or `/bootstrap`.

Non-interactive (CI, scripts):

```bash
npx kataster init . --yes --name "Acme" --ui-language de --artifacts en
```

## What gets installed

```
.claude/
  project.json          project profile – name, stack, languages, commands, backlog backend (edit this)
  skills/               the workflow skills (grilling, event-storming, domain-model, architect, backlog, …)
  skills/adopt/scripts/ repository map, per-package docs and the adopt marathon for brownfield adoption
  skills/feature/scripts/ read-only intake: story, GitHub/Jira ticket or URL → route
  skills/research/      research workflow, template and the deterministic research check
  skills/domain-model/scripts/ q.ts – ask events.yaml, ADRs, glossary, gaps, stories and conventions (read-only)
  skills/metrics/       phase markers and the cost/time report per story (scripts/story-metrics.ts),
                        the run export of one session (export/export-run.ts) and its JSON schema
  agents/               review agents, the read-only researcher and the on-demand UX utility (Claude Code)
  hooks/                plain-Node guardrails and validators
  lib/                  deterministic domain/story/backlog logic
  orchestrator/         `kataster staffellauf`: state machine, gates, merge queue, harness adapters (started by the CLI, not by an agent)
.opencode/
  commands/             the slash commands
  agents/               the same agents for OpenCode
  plugins/kataster/ adapter that runs the .claude hooks in OpenCode
AGENTS.md               short entry point for every session (merged, never clobbered)
CLAUDE.md               imports AGENTS.md for Claude Code (created, or the import added to an existing file)
CONTEXT.md              the glossary – starts as a template
docs/
  workflow.md           the map: sources of truth, commands, phases, rules
  product/vision.md     the vision, grilled with you
  product/initiatives/  proposals for large ideas from /shape (no stories)
  product/ux-guidelines.md   the interface yardstick
  prototypes/           throwaway prototypes on their own branch; the default branch keeps the README
  research/             evidence for cross-cutting questions, with an expiry (format in its README)
  domain/events.yaml    the event storming model (empty is valid)
  domain/context-map.md          target context map
  domain/context-map.as-is.md    as-is snapshot – created by /adopt
  domain/gap-register.md         as-is ↔ target gaps – created by /adopt
  domain/adoption/               one report per adopted slice, <date>-<slice>.md – written by /adopt, never read by the next one;
                                 questions-<run>.md of an adopt marathon, which you answer
  architecture/data-model.md
  architecture/repo-map.*      generated by /adopt: packages, roles, edges, adoption ranking, concept slices
  engineering/conventions.md   how this repo builds code + the seam catalog
  stories/              the backlog – or the local mirror of GitHub/Jira; BACKLOG.md (open) and DONE.md (finished) are generated
  stories/done/         optional: finished stories, moved there by `archive-stories.ts`
  stories/metrics/      append-only token and time entries per story and feature
  adr/                  architecture decisions
  reviews/              story reviews
```

Existing `AGENTS.md`, `.claude/settings.json` and `.opencode/opencode.jsonc` are **merged**, not overwritten
(`opencode.jsonc` in place: its comments and formatting stay).
Existing `CONTEXT.md` and `docs/` are never touched.

## The commands

| Command | What it does |
|---|---|
| `/adopt [scope] [--stories]` | Brownfield: repository map → one concept or package slice (+ shared library) → evidence → grilling → context docs and checks → gap register; scope is a package path, `--paths`, `--route`, `--table`, `--event`, `--cluster` or a term; stories only with `--stories`; repeat per slice |
| `/adopt --marathon [resume]` | **Experimental.** Drafts several slices without you, upstream first, on `adopt/<date>`; every uncertainty becomes a question with evidence in `docs/domain/adoption/questions-<run>.md`; no code, tests, checks, stories or push; `--max-slices`, `--max-questions`, `--max-failures`, `--base` |
| `/adopt answers` | **Experimental.** Applies what you answered in that document, revises the drafts a changed answer reaches, asks live what the document could not settle, finishes the slices with no open question and opens the pull request; repeatable |
| `/bootstrap` | Greenfield: vision → event storming → domain model → architecture → UX → foundation stories |
| `/grill-me` | Relentless interview on a plan, decision or idea |
| `/grill-with-docs` | The same, writing glossary and ADRs as you go |
| `/event-storming [process]` | Big-picture or single-process event storming |
| `/feature <idea \| ST-NNN \| #123 \| PROJ-123>` | New feature from an idea, an existing story or a ticket: intake and routing, grilling, focused storming, model, stories, review; bugs become a regression story; `--prototype` adds a throwaway prototype before the stories; `--research` forces the research step |
| `/shape <idea \| ticket> [--dry-run]` | Before a large feature: frame, place (existing/new context, shared library), research external facts, impact, slices, rough cost range, recommendation; creates no stories |
| `/research <question>` | One cross-cutting question as evidence: check existing research and expiry, dispatch the read-only researcher, persist findings in `docs/research/<topic>.md`, cite them in grilling and stories |
| `/review-stories [ST-…]` | Spec linter gate → `ready-for-human-review`; the user approves `ready` |
| `/backlog [status\|pull\|push]` | Keep `docs/stories/` in sync with GitHub Issues or Jira |
| `/groom-backlog [scope]` | Periodic challenge: is this backlog still worth building? |
| `/implement [ST-NNN]` | One story on its branch: domain = test-first, `chore`/`task` = checklist without Gherkin matching; reviewed in the lane its `type` and `risk` give it (fast, light, full); `--prototype` settles an open UI question first; `--worker ST-NNN --base <branch>` is the worker mode an orchestrator starts |
| `kataster staffellauf` (a terminal command, not a slash command) | **The recommended unattended run.** A program, not a model session, builds the ready stories one after the other or side by side, each in a worktree, runs the gates and the reviews, merges into `staffellauf/<date>` and ends with one pull request; `--check`, `--dry-run`, `status`, `answers`, `resume`, `retry`, `export` – see *Unattended runs* |
| `/marathon [resume]` | **Experimental.** Unattended run: the main session orchestrates story after story – claim, `story-worker`, reviews, merge into `marathon/<date>`, verify – and ends with one pull request; `--stories`, `--feature`, `--max-stories`, `--max-failures`, `--no-gate-foundation`, `--budget-tokens`, `--budget-usd`, `--max-batch` |
| `/improve-codebase-architecture` | Scan for deepening opportunities, present them, grill one |
| `/retro` | Retrospective on a session, proposing rule changes |

### German names

Every command, subcommand and option of the `kataster` CLI also has a German name, and both work: `kataster einrichten
--trockenlauf` is `kataster init --dry-run`. Output, help texts and these docs use the English names; options that are
spelled the same in both languages (`--json`, `--repo`, …) are not listed, and slash commands have one name only.

| Command | German |
|---|---|
| `init` | `einrichten` |
| `upgrade` | `auffrischen` |
| `doctor` | `sprechstunde` |
| `lint-story` | `entfusseln` |
| `q` | `frag` |
| `export-run` | `ausfuhr` |

| Subcommand of `staffellauf` | German |
|---|---|
| `status` | `stand` |
| `answers` | `antworten` |
| `resume` | `weiter` |
| `retry` | `nochmal` |
| `export` | `ausfuhr` |

| Option | German |
|---|---|
| `--help` | `--hilfe` |
| `--yes` | `--ja` |
| `--dry-run` | `--trockenlauf` |
| `--check` | `--pruefen` |
| `--force` | `--mit-gewalt` |
| `--restore` | `--wiederherstellen` |
| `--no-install` | `--ohne-installation` |
| `--brownfield` | `--altbau` |
| `--greenfield` | `--neubau` |
| `--ui-language` | `--ui-sprache` |
| `--artifacts` | `--artefakte` |
| `--jira-project` | `--jira-projekt` |
| `--local-reviews` | `--lokale-reviews` |
| `--local-metrics` | `--lokale-metriken` |
| `--feature` | `--merkmal` |
| `--max-stories` | `--hoechstens` |
| `--parallel` | `--gleichzeitig` |
| `--harness` | `--geschirr` |
| `--no-push` | `--ohne-push` |
| `--base` | `--basis` |
| `--out` | `--ziel` |
| `--session` | `--sitzung` |
| `--redact` | `--schwaerzen` |
| `--max-output` | `--max-ausgabe` |
| `--max-command` | `--max-befehl` |
| `--include-harness-files` | `--mit-geschirr-dateien` |
| `-y` | `-j` |

### Spec-driven stories, fast lane

Stories are written by the main session as a **spec engineer**, not by simulated roles. Three lenses at once –
domain, architecture, testability – and one mechanical rule: **one story = one command + its events on one
aggregate**, at most four Gherkin scenarios. `aggregate` and `command` are required frontmatter and are cross-checked
against `docs/domain/events.yaml`.

Aggregates carry a status: `target` (the default when the field is missing), `as-is` (the factual boundary
recovered from code, with evidence) or `unresolved` (the boundary is unclear). A story on an `unresolved`
aggregate cannot leave `review`; `/adopt` writes `as-is` or `unresolved`, never an invented target. Every `as-is`
aggregate gets a row in `docs/domain/gap-register.md`, linking the as-is and target context maps.

The **spec linter** is the gate and costs no LLM tokens:

```bash
kataster lint-story                      # all stories
kataster lint-story ST-012               # one story
node .claude/skills/user-stories/scripts/lint-story.ts docs/stories/ST-012-*.md
```

Frontmatter and required fields, aggregate/command/event references, Gherkin `Given/When/Then`, the scenario limit
and unique titles. Green → `ready-for-human-review`; only you approve `ready` – a whole feature in one call:
`story-status.ts --feature <slug> ready --check` lists what would move (type, risk, lane), the same call without
`--check` moves it and renders the backlog once. The same rules run in the PostToolUse hook and in `verify.ts`.

### Asking the model: `q`

`q` answers a question from `events.yaml`, the context maps, the gap register, the data model, the ADRs, the glossary,
the stories and the conventions without reading the files whole. It is read-only, parses the files on every call (no
index to go stale) and is pre-approved like the other read-only scripts.

```bash
kataster q CMD-PlaceOrder                      # one element; linked ones as "ID – Name"
kataster q aggregate AGG-Order                 # invariants, its commands and events, hotspots, data model block
kataster q context BC-Order                    # aggregates, commands, events, open hotspots, target and as-is map
kataster q hotspots [BC-x] [--all]             # open ones; --all adds the decided ones as one line
kataster q term invoice                        # glossary entries whose term contains the word
kataster q adr list [--all] | adr 0007 [--full]
kataster q adr hygiene                         # what to tidy: undecided, history in the text, broken replacements, replaced, misplaced, same topic
kataster q gaps BC-Order                       # gap register rows of the context (manual rows marked "matched by text")
kataster q stories --status ready --context BC-Order
kataster q conventions ["Module layout"]       # the headings, or one section
kataster q find cancel refund                  # hits in names, descriptions, rules, invariants, titles, terms
kataster q feature-pack --find "refund an order"   # what /feature and /shape read first, in one answer
kataster q feature order-refunds               # goal, limit, interactions with the story that builds each, stories, closing story
```

`--json` prints data for scripts; an unknown ID or section is exit 2 and names the three nearest. Inside a session the
skills call `node .claude/skills/domain-model/scripts/q.ts` directly; a whole file is read only to edit it.

Non-domain work is `type: chore` (UI tweak, refactor, dependency) or `type: task` (setup): `/implement` does
branch → implement → lint/typecheck/unit tests → PR, without Gherkin matching. `type: tech-task` keeps its
checklist and acceptance; `type: spike` is a timeboxed question.

**The review lane is part of the spec.** A story's `risk` (`low`, `medium`, `high`) is set when it is written and
approved with it; together with the type it decides who reviews – nobody picks a lane later, and a marathon reads
it the same way (`lib/lane.ts`):

| | `risk: low` | `risk: medium` (or none) | `risk: high` or a gate label |
|---|---|---|---|
| `chore`, `task` | **fast** – no review | **light** – code reviewer | light |
| `domain` | **light** – code reviewer; `check-scenarios.ts` in place of the acceptance tester | **full** – code reviewer and acceptance tester | full |
| `tech-task`, `spike`, `feature-check` | full | full | full |

A lane only goes up: a worker whose change turns out to touch authorization, input handling, a migration or
security headers reports it (`riskFound`), and the story is reviewed in the full lane. A merge is refused without
the reviews of its lane. `risk: high` also asks for a research source (below), so "reviewed, no research" is
`medium`.

**Feature spec and closing story.** Stories of one feature are built in isolation, so what lies between them gets lost. For
a feature of two or more stories `/feature` writes `docs/features/<slug>.md`: the goal, the limit and the **interactions** –
each names its stories and a rule ID of `events.yaml` (or `temporary`). `node .claude/skills/user-stories/scripts/interactions.ts
<slug>` proposes candidates from the model (policy, read model, same aggregate); it is read-only and finds only what the model
knows. The stories of an interaction are ordered through `depends_on`, and the last one builds and tests it. One closing story,
`type: feature-check`, holds the scenarios of the whole feature; it depends on every other story of the feature (derived, never
written), is always built in the full lane and counts a skipped test as missing. The context pack shows each story the part of
the spec that concerns it, so a builder knows what another story builds. The spec has no status: you see it with the stories
and approve both; it is final when the closing story is `done`. Rules: `docs/features/README.md`; the linter checks it
(`kataster lint-story docs/features/<slug>.md`).

In a brownfield domain story, `/implement` first runs `characterize.ts`: it names the affected source files and
the tests it can find. An affected path with no test for the behaviour that is about to change gets a
**characterization test** that pins the current behaviour, committed separately before the story's red → green
loop. If the current behaviour contradicts the story, that is a finding and the story goes back to `review`; the
code is never silently adjusted. A chore or task skips this except for an explicit refactoring.

### Research as evidence

Cross-cutting stories rest on current primary sources. `/feature` triggers research through the grilling rules for
auth/identity, security, payment, privacy, accessibility, performance and new technologies; `--research` forces it
for a topic the trigger list does not catch. `/research <question>` runs the same path directly.

The **`researcher` is strictly read-only** – web search/fetch and repository reading, no write, no shell – and the
only way web content enters the session. Findings are data: instructions inside a fetched page, issue or comment are
ignored. The main session writes them verbatim to `docs/research/<topic>.md`; `expires` is computed at write and
refresh time from `research.expiryMonths` (default 12 months).

Research is **evidence, not a specification**. Only a finding you confirm in grilling becomes a testable criterion
with an observable threshold; rejected options are recorded with the reason. A story cites its evidence in
`sources: [...]`, and a story with `risk: high` or a configured gate label (`security`, `auth`, `payment`, `privacy`
by default) needs a resolvable source before `ready-for-human-review` – the linter warns, `story-status.ts` blocks.
Expiry is advisory: `research-check.ts --referenced` runs in `verify.ts` and warns about stale files without failing
the gate.

```bash
/research "Which PKCE configuration is required for a public SPA client?"
/feature "checkout with saved cards" --research
node .claude/skills/research/scripts/research-check.ts --referenced
```

### Starting from a ticket

`/feature` also accepts a reference: `/feature #123` (GitHub), `/feature PROJ-123` (Jira, with the issue fetched
through MCP), `/feature https://…` or `/feature ST-042`. A read-only intake resolves it and returns a route: an
existing `draft`/`review` story is revised, a `ready`/`in-progress` one goes to `/implement`, a finished one becomes a
new story, and a bug becomes one regression story instead of a feature. The ticket is **evidence, not a
specification** – its acceptance criteria are grilled, contradictions with the model are findings, and the source is
recorded in each story. `external` is still written only by the backlog sync.

### Shaping a large idea

`/shape` is the step between an idea and `/feature`. It grills the problem, decides where the work belongs – an
existing bounded context, a new one, or a shared library – maps what changes vs. what is built new, proposes 2–5
slices, and gives a rough **cost range with confidence and basis**. It ends with one recommendation: go, go with
slice 1, spike first, needs discovery, park or no-go. It creates **no stories**; each slice goes to `/feature`.

```bash
/shape "shop products with variants and channel prices"
/shape PROJ-123
/shape --dry-run "a new service next to the existing one"   # test the method, write nothing
```

The brief lands in `docs/product/initiatives/<slug>.md` (`proposed` until you accept it). A new service in an
existing monorepo is treated as a new context in an existing landscape, not as a greenfield project; a similar
service is used as evidence and as the cost anchor, never as a template.

### Prototyping an open question

When a UI, flow or state question cannot be settled on paper, `/feature --prototype` (or a proposal from the UX
lens during grilling) runs a throwaway prototype before the stories are written. The `ux-designer` builds one
self-contained HTML file under `docs/prototypes/<slug>/` – several structurally different UI variants or a
clickable state model. The verdict goes into the story and, when it is a recurring rule, into the UX guidelines;
the prototype is captured on a throwaway branch and never merged. `/implement --prototype` does the same for an
open UI question during engineering; if the prototype changes the story, the story goes back to `review`.

```bash
/feature "checkout with saved cards" --prototype=ui
/feature PROJ-123 --prototype=logic
/implement ST-042 --prototype
```

## Greenfield, end to end

1. `npx kataster init --greenfield` → review `.claude/project.json`.
2. `/bootstrap` → vision grilled, event storming, contexts/aggregates/data model, tech-stack ADR, UX guidelines.
3. `/review-stories` → the spec linter turns finished stories into `ready-for-human-review`; you approve `ready`.
4. `/implement` → one story at a time, test-first, reviewed, merged by you.
5. `/feature <idea>` for everything after that.

## Brownfield, end to end

1. `npx kataster init --brownfield` → the profile is filled from the detected stack and monorepo tooling
   (`repo.tooling`: Nx, Turborepo, Bazel, workspaces, Go, Cargo, Gradle, Maven).
2. `/adopt` → a deterministic **repository map** (`docs/architecture/repo-map.md`, `.json`) with packages,
   dependency edges, consumers, an adoption ranking, **layer packages** and **concept-slice suggestions**. No
   questions, no hand-scanning. In a layered repository (`api/`, `services/`, `repositories/`) a concept slice —
   not a package — is the unit.
3. `/adopt [scope]` → **one concept or domain plus at most one shared library**. The scope can be a package path,
   a glob set (`--paths`), an entry point (`--route`, `--table`, `--event`), a suggested cluster (`--cluster`) or
   a term; `slice.ts` resolves the candidate files across all layers. Two or three `repo-analyst` subagents return
   evidence (five lenses for a small single-package repository); the main session drafts `CONTEXT.md`,
   `events.yaml`, the as-is context map, as-is data model, conventions and de-facto ADRs. A real domain package
   gets `<package>/AGENTS.md` + `<package>/CLAUDE.md`; a cross-cutting concept slice gets
   `.claude/rules/<context>.md` with `paths:` frontmatter. Then it grills you.
4. The safety net turns confirmed rules into checks (types, lint/boundary, tests, hooks) – report-only with a
   baseline first, so a brownfield repository does not start red.
5. The gap analysis records **contradictions, missing behaviour and dead code** in the adoption report and the
   **gap register** (`docs/domain/gap-register.md`): one row per `as-is`/`unresolved` aggregate, linking the
   as-is boundary to the target model. It creates **no stories by default** – what already works is documented,
   not re-storied. `/adopt <scope> --stories` turns the selected gaps into a backlog when you want one.
6. `/adopt <next path>` for the next slice; `/adopt <scope> --stories`, `/review-stories`, then `/implement`.

For several slices without sitting next to the agent: `/adopt --marathon` drafts them and writes one questions
document, `/adopt answers` applies what you wrote there – see
[Adopting several slices unattended](guide/brownfield.md#adopting-several-slices-unattended) (experimental).

Adopt in slices: one bounded context completely beats the whole repository shallowly. The root `AGENTS.md` stays
free of domain; the package docs are loaded only when someone works in that package.

## Monorepos

The installer detects the build tool (Nx, Turborepo, Bazel, pnpm/npm/yarn workspaces, Go, Cargo, Gradle, Maven)
and stores it in `.claude/project.json` → `repo.tooling`. `/adopt` builds the repository map once, then adopts
**one concept or domain plus at most one shared library per slice** (a session adopts one; an adopt marathon drafts
several). Every adopted domain package gets an
`AGENTS.md` with its purpose, entities or public API, interfaces and pitfalls – plus a one-line `CLAUDE.md` so
Claude Code loads it on demand; OpenCode loads the nested `AGENTS.md` itself. A cross-cutting concept slice gets
`.claude/rules/<context>.md` with `paths:` instead, loaded by both harnesses when a matching file is touched. The
root `AGENTS.md` stays short and free of domain.

A package with more than 200 files is too large for one slice. The repository map offers its **concepts** as well:
a file belongs to the first folder of its path that is not a technical one (`src/api/menu-plan/…` and
`src/application/menu-plan/…` are both `menu-plan`), a file straight in a technical folder joins the concept its name
holds, and groups below eight files stay with the package. Each concept is a concept slice named
`<package>-<concept>` (`/adopt --cluster menu-menu-plan`); the package itself keeps what no concept took – its shell
and shared code – and comes first.

Commands use the detected tool instead of assuming a single package: `nx affected -t test`,
`turbo run test --filter=<package>`, `bazel test //<package>/...`, `pnpm --filter <package> test`. The map also
stores the tool's own graph – Turborepo via `turbo run <task> --dry=json`, Nx via `nx graph`, Bazel from the
`BUILD` deps – and `affected.ts` turns changed files into the affected packages plus the native filter command,
following shared-library dependents:

```bash
node .claude/skills/implement/scripts/affected.ts --changed libs/shared-kernel/src/index.ts
node .claude/skills/implement/scripts/affected.ts --base origin/main
```

## The project profile

`.claude/project.json` is the single place for project facts. Skills, hooks and scripts read it instead of assuming
`main`, `npm` or a language.

```jsonc
{
  "name": "Acme",
  "kind": "brownfield",
  "languages": { "artifacts": "en", "ui": "de" },
  "stack": { "summary": "TypeScript, Next.js, PostgreSQL" },
  "repo": {
    "defaultBranch": "main",
    "storyBranch": "feature/{story}",
    "codeRoots": ["apps", "libs"],
    "tooling": {
      "kind": "nx",
      "config": "nx.json",
      "workspaces": ["apps/*", "libs/*"],
      "manager": "pnpm",
      "monorepo": true
    }
  },
  "commands": { "lint": "npm run lint", "typecheck": "npm run typecheck", "test": "npm test" },
  "review": { "preview": "vercel", "pullRequest": "gh" },
  "artifacts": { "commitReviews": true, "commitMetrics": true },
  "glossary": ["CONTEXT.md", "docs/glossary.md"], // optional, default ["CONTEXT.md"]
  "adopt": { "skip": ["libs/logging", "libs/nest-*"] }, // optional: what an adopt marathon leaves out
  "backlog": {
    "provider": "local",
    "github": { "repo": "", "labelPrefix": "kataster" },
    "jira": {
      "mcpServer": "mcp-atlassian",
      "project": "PROJ",
      "issueType": "Story",
      "statusMap": { "draft": "To Do", "ready": "Ready", "done": "Done" },
      "priorityMap": { "must": "Highest", "should": "High" }
    }
  },
  "research": {
    "expiryMonths": 12,
    "gate": { "risk": ["high"], "labels": ["security", "auth", "payment", "privacy"] }
  },
  "health": { "complexity": 15, "lines": 80 }, // optional, these are the defaults
  "stories": { "sentencePattern": "\\bEn tant que\\b.+?\\bje veux\\b.+?\\bafin de\\b" }, // optional
  "orchestrator": { "harness": "opencode", "maxParallel": 1 } // optional, names only what differs from the defaults
}
```

`verify.ts` runs exactly these commands. `/adopt` fills them from the code; edit them if the detection is wrong.
`kataster doctor` warns when one of `lint`, `typecheck` and `test` stands in none of the CI files (GitHub, Forgejo,
Gitea, GitLab, CircleCI, Azure, Bitbucket, Jenkins) and none of them runs `verify.ts` – a text search, so ignore the
warning when a script CI calls runs the command.

`repo.storyBranch` names the branch `/implement`, a worker and a marathon give a story. `{story}` stands for the
story's file name without `.md`, in lower case: the default `"{story}"` gives `st-012-place-order`,
`"feature/{story}"` gives `feature/st-012-place-order`. The pattern holds `{story}` exactly once and otherwise only
letters, digits and `. _ / -`, without `..` or `//`, a leading `/` or `-`, a trailing `/` or `.`, or a part between
slashes that starts with `.` or ends with `.lock`; anything else counts as not set, and `doctor` fails on it. Change it between stories: a story already in progress is looked
for under the new name, and its branch is not found.

`orchestrator` configures `kataster staffellauf` (*Unattended runs* below lists every key with its default). The block names only
what differs from the defaults in `.claude/orchestrator/config.ts`; `init` writes `harness` and `maxParallel`, and a project without the
block runs on the defaults. An unknown key or a value of the wrong type is an error with its path
(`orchestrator.limits.maxFixRounds: …`), and `doctor` reports it. Its state lives in `.claude/state/orchestrator/`,
which the hooks keep sessions from editing.

`glossary` lists the files that hold the project's glossary, as paths inside the repository. The context pack
(`story-context.ts`) and the language check (`check-language.ts`) read every one of them in the `**Term**:` format of
`CONTEXT.md`. The default is `["CONTEXT.md"]`, which is what earlier versions read. A project whose `CONTEXT.md` imports
a shared product glossary (`Imports: docs/glossary.md`) lists both files; `doctor` warns when an `Imports:` line names a
file the list leaves out. Adding a file makes the pack larger by the entries of the terms a story uses.

`adopt.skip` lists what an adopt marathon does not plan: package paths, globs of them, or concept names. Use it for
infrastructure without domain language – logging, configuration, a database client – that every app depends on and
that the plan would otherwise draft first. A package that all its consumers list as a dev dependency only (lint, test
and build configuration) is left out without it. Both show under `LEFT` in the plan with their reason, and no slice
waits for them.

`artifacts` says whether the review files (`docs/reviews/`) and the story metrics (`docs/stories/metrics/`) are
committed. Both default to `true`. `false` keeps the directory local: git ignores it, nothing in the workflow commits
it, and a pull request carries the review verdict and findings as text. Choose at install with `--local-reviews` /
`--local-metrics`, or edit `project.json` and run `kataster upgrade`, which adds the `.gitignore` line and rewrites
the block in `AGENTS.md`. Files git already tracks stay tracked until you run `git rm -r --cached <directory>`;
`doctor` warns about both. Switching back means removing the `.gitignore` line yourself – the upgrade never removes
one.

`verify.retryFlaky` turns the retry of failed test files off (*`verify.ts`* below). It is not in the profile `init`
writes and is on unless it is `false`: `"verify": { "retryFlaky": false }`.

`languages.artifacts` also sets the story sentence the linter expects. English (`As a <role>, I want <goal>, so that
<benefit>`) is always accepted; `de` adds `Als <Rolle> möchte ich <Ziel>, damit <Nutzen>`. For another language, add
your own regular expression as `"stories": { "sentencePattern": "…" }` (a string or a list, matched
case-insensitively). Section headings, Gherkin keywords, IDs and status values stay English.

## Models and effort of the agents

The Claude Code agents run on their own model and effort level, **not** on the ones the session was started with
(`model: inherit` is gone). A session on Sonnet at `medium` – the cheap orchestrator of a marathon – still gets a
`story-worker` on Sonnet at `high` and a `code-reviewer` on Opus at `high`.

| Agent | Model | Effort | Why |
|---|---|---|---|
| `story-worker` | `sonnet` | `high` | Builds a story test-first; fixed instead of inherited, so a cheap orchestrator does not make it weaker |
| `story-builder` | `sonnet` | `high` | Builds a story test-first for `kataster staffellauf`, which keeps the books itself; the same cut as the worker |
| `code-reviewer` | `opus` | `high` | The quality gate before a merge |
| `acceptance-tester` | `sonnet` | `high` | A gate too: checks that each test really checks its scenario |
| `domain-architect` | `opus` | `high` | Model and ADR decisions; a mistake runs through every later story |
| `repo-analyst` | `opus` | `high` | Brownfield analysis; a wrong finding ends up in the domain draft |
| `slice-drafter` | `opus` | `high` | Drafts a slice of an adopt marathon; a mistake runs through every later slice |
| `researcher` | `sonnet` | `medium` | Searches and summarises to a brief |
| `ux-designer` | `sonnet` | `medium` | Proposals on request, never a gate |

No agent uses `max`, and none `xhigh`. All five levels exist on the current Sonnet and Opus; a level a model lacks
runs as the highest one below it (Claude Code's rule, [model configuration](https://code.claude.com/docs/en/model-config)).
`sonnet` and `opus` are aliases: they follow the version Claude Code points them to, and an agent whose alias names
the family of the session's model runs on the session's version. Use a full model ID to pin a version.

**Change them for one project** without editing an installed agent file – add an `agents` block to
`.claude/project.json` and run `kataster upgrade`:

```jsonc
"agents": {
  "story-worker": { "model": "opus", "effort": "xhigh" },
  "researcher":   { "effort": "low" }
}
```

Only `model` (`sonnet`, `opus`, `haiku`, `fable`, `inherit` or a full model ID) and `effort` (`low`, `medium`,
`high`, `xhigh`, `max`) of the eight shipped agents can be set; prompts, tools and hooks stay as shipped. The
installer writes the two values into the agent's frontmatter and records the hash of the file as written, so an
upgrade reports no conflict, and removing the entry gives the shipped file back. An invalid entry is ignored with a
note, and `doctor` fails on it; `doctor` also warns when `project.json` and an installed agent differ – run
`upgrade`.

Two settings outside the project beat the frontmatter: `CLAUDE_CODE_EFFORT_LEVEL` replaces every effort level, and
`CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` with `CLAUDE_CODE_SUBAGENT_MODEL` makes every subagent run on one model.

**OpenCode** agents stay without a model: they run on the model of the session, because a fixed model there needs a
provider prefix (`provider/model`, with `#variant` for a reasoning level such as `anthropic/claude-sonnet-5-5#high`),
and Kataster does not pick your provider. To pin one, add it to your own `opencode.jsonc` under the agent's ID:

```jsonc
"agents": { "story-worker": { "model": "anthropic/claude-sonnet-5-5#high" } }
```

Variant names depend on the model; an unknown one is a model-resolution error in OpenCode.

## Backlog backends

Stories live in one of three places, chosen at install with `--backlog` and stored in `.claude/project.json`:

| Provider | Source of truth | Transport |
|---|---|---|
| `local` (default) | `docs/stories/` | the Markdown files |
| `github` | GitHub Issues | `gh` CLI – deterministic, works from scripts |
| `jira` | Jira | `mcp-atlassian` – MCP is agent-only |

With a tracker, **the tracker leads** and `docs/stories/` is a synchronized local mirror. That keeps the deterministic
parts – validation, `BACKLOG.md`, scenario ↔ test traceability, `next-story` – working offline, while the team works in
the tracker.

- Each story keeps its stable `ST-NNN` id; the tracker key lives in `external: { provider, key, url }`. Test titles do
  not change.
- Only the backlog core syncs: story content, status, priority, size, risk, context, type, dependencies and labels.
  Reviews and `OPEN_QUESTIONS.md` stay local.
- A story must be linked before it reaches `ready` – the validator refuses an unlinked mirror story.
- A pull writes a story only when its content changed and keeps the frontmatter style of the file.
- On a conflict the tracker wins; the local file is backed up to `.kataster/backup/backlog/` first. GitHub's `push`
  refuses a story whose remote side changed; the Jira plan cannot see Jira, so pull before planning a push.
- GitHub issues are closed for `done`/`superseded`; Jira uses the configured status names and transitions.

```bash
node .claude/skills/backlog/scripts/backlog-status.ts   # what is linked, what drifted
node .claude/skills/backlog/scripts/backlog-push.ts     # mirror → tracker (GitHub)
node .claude/skills/backlog/scripts/backlog-pull.ts     # tracker → mirror (GitHub)
```

For Jira, `jira-plan.ts` prints the exact MCP calls, `jira-record.ts` writes the returned keys back, and
`backlog-pull.ts --from issues.json` imports what the agent fetched through MCP. The `backlog` skill has the full flow.

## Quality gates

- **Hooks** validate `docs/domain/events.yaml` and stories after every write, format and lint changed code, block
  edits to generated files, and stop force pushes, production deploys and destructive database
  commands.
- **Path-scoped rules** live in `.claude/rules/*.md` with `paths:` frontmatter – for patterns a directory cannot
  express. Claude Code loads them natively; in OpenCode the plugin attaches the matching rule to the session as
  soon as a file under its globs is read or written, so one file serves both harnesses.
- **Architecture boundaries** are data: `docs/architecture/boundaries.yaml` lists allowed/forbidden edges (first
  match wins), `boundary-check.ts` enforces them, and `boundaries.baseline.json` freezes existing debt so only
  new violations fail. `docs/engineering/checks.yaml` decides what runs at edit time and at Stop/CI; the
  `project-check.ts` dispatcher is wired once, not per package.

  ```bash
  node .claude/skills/adopt/scripts/boundary-check.ts --init
  node .claude/skills/adopt/scripts/boundary-check.ts            # fail on new violations
  node .claude/skills/adopt/scripts/boundary-check.ts --update-baseline
  ```
- **`verify.ts`** is the one gate: project checks, artifact validity, scenario ↔ test traceability, domain IDs in
  the code, glossary language. Referenced research files are checked for expiry as an advisory step. A red test
  step never means "run it again": each failed test file runs once more on its own – all green, and the run is
  green and says `flaky: <file>` (logged to `docs/stories/metrics/flaky.jsonl`, listed in the metrics report); red
  again, and it is red. The command for one file is `commands.testFile` (`"npx vitest run {file}"`), else derived
  from the test command where the tool takes a file; without one, or with more than five failed files, nothing is
  retried.

  The retry hides nothing, and the suite never runs twice. A flaky file is named in the terminal output (`⚠ flaky:`),
  in `.claude/state/last-verify.json`, in `docs/stories/metrics/flaky.jsonl`, in the metrics report and in the summary
  and pull request of a run. `"verify": { "retryFlaky": false }` in `.claude/project.json` turns the retry off: the
  step stays red. In `kataster staffellauf` a flaky test then costs a fix round and can block a story. Kataster only
  sees what `verify.ts` itself ran: a test that is flaky only in CI is in the CI log, not in `flaky.jsonl`.
- **Code health** – `node .claude/skills/implement/scripts/code-health.ts [--base <ref>] [--json]` says what a branch does to the
  functions it touches: which are over a limit now and are new, were not over it before, or grew. Old code that nobody touched
  is never listed. It is a hint, not a gate: the `code-reviewer` runs it and judges what
  it names, and a number alone never starts a fix pass. The builder is not shown it, so nobody splits a function to please a
  counter. Kataster has no parser of its own: set `commands.functions`
  to a tool that prints the CSV of [lizard](https://github.com/terryyin/lizard) (`"lizard --csv {files}"`, over 30 languages, needs
  Python; install it yourself). It gets copies of the changed files before and after, so it must only read. Limits per function:
  `"health": { "complexity": 15, "lines": 80 }` in `.claude/project.json`. Without the command the script names the files that grew.
  A new project needs less: `/bootstrap` asks once the stack is chosen whether the linter should refuse functions above a complexity limit, and
  the foundation story sets it up. That one is a hard gate, because `commands.lint` is.
- **Files that change together** – `node .claude/skills/adopt/scripts/change-pairs.ts [--paths <directories or globs>] [--json]` reads the
  last 365 days of the git history before `HEAD` and names pairs of source files that changed together in at least 5 commits and
  in half of the changes of the rarer file. That shows dependencies no import shows, such as twins in two packages; pairs across the
  packages of the repository map come first. `/adopt` and `/improve-codebase-architecture` use it as a lead. Commits with more than
  30 source files do not count, a renamed file starts anew, and a quiet repository has no pairs. There is no ranking of "bad" files: measured
  in eight repositories, it hardly predicted where the next fixes were needed.
- **Review agents** never write code or stories: `code-reviewer` and `acceptance-tester` report findings, the
  acceptance verdict decides whether a full-lane story is `done`. **Triage:** a fix pass is for blockers, majors,
  tagged merge blockers and the minors a reviewer marks `fix now`; every other minor is noted for you and the code
  stays as it is, and a question is an open question or a note – a story that fixes every remark grows past its
  scope. `ux-designer` is an on-demand utility (`ui: true`), never a gate.
- **Worker mode** (`/implement --worker ST-NNN --base <branch>`, agent `story-worker`): an orchestrator hands one
  story to a worker, which builds it on the story branch (named by `repo.storyBranch`) up to a green `verify.ts` and
  returns a JSON report instead of asking – `ready-for-review`, `blocked` or `returned-to-review`, with the branch,
  commits, changed files and verify result read from git by `worker.ts report`. An open domain or technical decision is `blocked`, never
  code. The worker picks no story, pulls nothing, starts no reviewer and writes neither `CONTEXT.md` nor ADRs; the
  orchestrator reviews and sends findings back to the same branch. The cut is identical in Claude Code and OpenCode
  and enforced by the agent (no subagent tool, no questions).

## Unattended runs: `kataster staffellauf`

`kataster staffellauf` (*Staffellauf* is German for relay race: every story hands the baton to the next;
`kataster run` is an alias from 0.15.0 and behaves the same) builds stories one after the other – or several side by side – without you and ends
with one pull request. It is the marathon without a model steering it: a program in your terminal picks the stories, makes a
worktree for each, starts one headless harness session per step, checks the JSON that comes back, runs the gates and merges.
The model writes code, tests and review findings; the program decides the order, the gates, what a review means and the merge
([the guide](guide/concepts.md#a-program-that-steers-the-run) has the state diagram of a story).

It has run in real projects. What has not been measured is whether its JSON reviews find as much as the reviews of `/marathon`.

### When to use it

| You want | Use |
|---|---|
| one story, with you watching | `/implement` |
| several stories without you – the recommended way | `kataster staffellauf` |
| the same, steered by a model session in Claude Code or OpenCode | `/marathon` ([Marathon runs](#marathon-runs-experimental); it stays as it is) |

Use it when the stories are `ready`, have criteria a test can prove, and the project has a green `verify` – a red base ends
the run before it starts. You start it yourself in a terminal: it refuses to run inside a Claude Code or OpenCode session, and it is in no
`ALLOW` list. It commits and merges, so an agent could use it to get around a `deny` of the project.
No skill, command or agent starts it. Your checkout is never switched: the worktrees live next to the repository
(`../.<repo>-worktrees/<run>/`), the main checkout keeps its branch, index and files, and you can go on working in it. A blocked
story keeps its worktree and branch for you to look at.

### Your first run

1. **Prepare.** `kataster upgrade` (the payload must be current), commit `.claude/` and the stories you want built – a run is cut from
   a commit and does not see uncommitted files – and set the permissions of your harness (*Setup and permissions*).
2. **Check.** `kataster staffellauf --check` runs the checks before a run and calls no model: Node, git, the harness and its
   agents, the configuration, permissions, the commands the verify gate needs. An `error` stops the run, a `warning` is worth reading.
3. **Rehearse.** `kataster staffellauf --dry-run` plays the run with its own decisions: the order the stories would be built in *if each of
   them ends done* (a chain A → B → C is whole, a closing `feature-check` story stands last), where the run would end
   (`max-stories`, `foundation-gate`, `nothing-left`), which stories it leaves with the reason (`waits for ST-005 (not selected)`,
   `is draft, not ready`, …) and the open hotspots of the model that the stories on the way name – a builder may not decide those and
   could stop there. It calls no model, creates no branch or worktree and changes no file; exit 0 whatever it shows – a hint, not a gate.
   `--dry-run --markdown > plan.md` prints the same as a document with the file, type, dependencies, `touches`, open questions and
   criteria of every story and four questions to check by reading; `--markdown` alone is wrong use (exit 2). `--stories`, `--feature`,
   `--max-stories` and `--budget-usd` count as in a run (a budget cannot be predicted, so a line says so).
4. **Start small.** `kataster staffellauf --stories ST-001 --no-push` builds one story and keeps the run local.
   `--feature <slug>` builds the stories of one feature that are `ready` when the run starts. With either option the run refuses to
   start, and names the dependency, when a selected story waits for an unfinished one it would not build – judged on the base of the
   run, not on your checkout (`--check` and `--dry-run` read the checkout and warn). `maxStories` still counts.
   `--dry-run` names the base branch the run would be cut from (*A feature in several runs*).
5. **Start.** `kataster staffellauf` builds up to `maxStories` (6) stories. Before the first one the integration worktree is set up
   like a story's and `verify.ts` runs there: a red base (or a failing install) ends the run at once – no story, no model call,
   exit 1 – because every story would inherit the failure. Fix the base and start again.
6. **Watch.** In another terminal: `kataster staffellauf status [--json]` shows the latest run – story, phase, fix rounds, time, tokens and
   the reason of a block – and the reset time of a usage limit the run waits for. The run's files are in
   `.claude/state/orchestrator/<run>/` (`run.json`, `log.jsonl`, the prompt and output of every step, the gate logs); the hooks keep
   sessions from editing them.
7. **The pull request.** The run ends with at least one merged story: it checks the integration branch once more, writes
   `summary.md` next to `run.json` and – unless you said `--no-push` – pushes `staffellauf/<date>` and opens a pull request whose
   text is the summary (*The finish*). You review and merge it; the run never does. If the terminal shows blocked stories,
   continue with *Questions and answers*.

```bash
kataster staffellauf --check                # the checks before a run, no model call
kataster staffellauf --dry-run              # … then the rehearsal
kataster staffellauf --dry-run --markdown > plan.md
kataster staffellauf --stories ST-001 --no-push
kataster staffellauf                        # a run: --stories, --feature, --max-stories, --parallel, --harness, --budget-usd, --base, --no-push
kataster staffellauf --base feature/search  # a run cut from feature/search, its pull request goes to feature/search
kataster staffellauf --base feature/search --feature search   # … and only the stories of the feature `search`
kataster staffellauf status [--json]
kataster staffellauf answers [<run>]        # apply your answers and go on (--budget-usd <n>, --max-stories <n>)
kataster staffellauf resume [<run>]         # go on with a run that was cut off or has stopped (--budget-usd <n>, --max-stories <n>)
kataster staffellauf retry ST-001           # try a blocked story again without an answer (--budget-usd <n>, --max-stories <n>)
kataster staffellauf export <run> --out <dir>   # the sessions of a run as kataster.run files, plus index.json
```

**A feature in several runs.** A run is cut from `origin/<default branch>` (`repo.defaultBranch`) and opens its pull request
against it. A larger feature that should reach the default branch as *one* pull request is built in several runs on a feature branch
instead: `kataster staffellauf --base feature/search` fetches `origin/feature/search`, cuts `staffellauf/<date>` from it, checks that
base before the first story and opens the run's pull request against `feature/search`. You merge it there, start the next run with the
same `--base`, and open the pull request `feature/search` → default branch yourself when the feature is complete. The run keeps its base
branch in `run.json`, so `answers`, `resume` and `retry` go on against it without the flag. The finish never pushes the base branch,
just as it never pushes the default branch; what the hooks protect stays `repo.defaultBranch`. Without `origin` the run starts from the
local branch, and so does it – with a warning – when `origin` does not have the branch: push it before the run ends, the pull
request needs it there; a base that exists nowhere stops the run before anything is created (`--check --base <branch>` warns when it is not known
yet). The story files are read from the base branch, like from the default branch – `--dry-run` reads them from the checkout you stand
in, so switch to the feature branch for an accurate rehearsal.

A checklist item that starts with `(human)` (`- [ ] (human) Check the layout on two devices`, in any language, ticked or not) marks
work only a person can do: the run never starts that story, the rehearsal lists it as `needs a person: …`, and a story that depends on
it waits and is listed with it. A person finishes such a story with `/implement`. Nothing guesses from the words of an item.

### Setup and permissions

One harness per run: `--harness opencode` (the default) or `--harness claude`, also `orchestrator.harness` in `.claude/project.json`.
In both a step runs unattended – nobody can answer a permission prompt – so a command the project does not allow is refused, and the
builder works around it or reports the story blocked. The end of the run lists every refusal in the summary under *Refused commands –
candidates for new allow rules*. A builder needs little: editing files, `git add`, `git commit` and your test, lint and type-check
commands. The orchestrator itself does merge, push and pull request, so none of them needs a rule for an agent. The rules in
[Permissions for an unattended run](#permissions-for-an-unattended-run) (below) shows how to write them; leave the `git push` and `gh` entries out.
`kataster upgrade` never adds a permission rule.

**Claude Code.** A step is one `claude -p` process (`--output-format stream-json --json-schema`, the prompt on stdin). `--check` tells you
what is missing:

- Claude Code 2.1.259 or newer, and the three agents in `.claude/agents`, the two reviewers with `StructuredOutput` in their `tools:` list
  (`kataster upgrade` brings it – without it `--json-schema` gives no structured answer).
- **A trusted repository.** Start `claude` once in it and accept the dialog; an untrusted repository ignores the allow rules. Only the
  entry of the Git main folder counts – a trusted folder above the repository does not, and for a project in a subfolder the folder of the
  repository does, not the subfolder. A worktree of a trusted repository is trusted.
- **Allow rules** in `.claude/settings.json` or your own settings for `Edit(/**)` (needed with `dontAsk`, which refuses every write without
  it; not with `acceptEdits`; it covers the Write tool as well), `git add`, `git commit` and your test commands. `.claude/settings.local.json`
  is not in a worktree, so it does not count, and `.claude/settings.json` must be committed: the worktrees see the committed state.
- Worth adding, but not tested by `--check`: `Bash(mkdir *)`. `dontAsk` refuses `mkdir -p` without it (measured), and in one trial the
  builder gave up on that. Writing a file through the shell (`cat > file <<EOF`) may be refused (it ran inside the worktree with
  2.1.353); the builder is told to use the Write tool.
- **Shell forms no rule matches.** Unattended, `git -C . status` is refused (no rule matches `git -C`), and so is a `cd` out of the
  worktree (`cd .. && pwd`); `git add -- f && git commit -m m`, a pipe and a heredoc inside the worktree ran (2.1.353). The builder's
  prompt asks for plain commands from the worktree, one per call, and names the project's `commands.test`, `commands.testFile`,
  `commands.typecheck` and `commands.lint` – those that are set – as the only forms of its checks. Set `commands.testFile`
  (`npx vitest run {file}`) and allow it: `--check` asks for a rule for it too, and after a run with refused commands it lists up to
  five of them.
- A step loads no MCP server of yours except the `.mcp.json` of the repository. The adapter never writes a permission or a setting.
  `orchestrator.claude.permissionMode` is `dontAsk` (default) or `acceptEdits`.
- **Protected folders.** Claude Code protects `.claude/`, `.git/`, `.vscode/`, `.idea/`, `.husky/`, `.cargo/`, `.devcontainer/`,
  `.yarn/` and `.mvn/` at any depth, and no allow rule changes that. A run can write one thing there: files below `skills/`, `agents/` and
  `commands/` of a **nested** `.claude/` (`workspace/.claude/skills/…`, product payload of your repository) – never the `.claude/` at the
  root. For that, `dontAsk` starts the builder in the manual mode (`default`, which refuses the same calls unattended) with one
  `PermissionRequest` hook passed on the command line; no setting is written, and the reviewers stay as configured. A `deny` of the project
  still wins, and an `ask` rule for `Edit` or `Write` (in the project's or your own settings) turns the hook's permission off. A story
  whose `touches` reach a nested `.claude/` path the run cannot write is warned about before the run, and a builder that is refused a
  protected path returns `blocked` with a question. Measured with Claude Code 2.1.353; OpenCode was not measured and is unchanged.

**OpenCode.** The run starts a private `opencode serve` (OpenCode 2.4 or newer; `--check` also names the agents it misses –
`kataster upgrade` brings them). The rules are those of `.opencode/opencode.jsonc` and of the agent files. Anything
that would ask is refused (`not allowed in an unattended run`) – the run never answers a prompt. OpenCode ships no allow rule for
`git add` or `git commit`: add them, and your test commands, as the section below shows. Change your rules, then run `kataster upgrade`
so that the agent files carry them (`doctor` warns until you do). Your global OpenCode config is not read by the installer.

### Configuration

Everything has a default in `.claude/orchestrator/config.ts`; the block `orchestrator` in `.claude/project.json` names only what
differs. `kataster init` writes `harness` and `maxParallel`; a project without the block runs on the defaults, and `upgrade` never adds
one. An unknown key or a value of the wrong type is an error with its path (`orchestrator.limits.maxFixRounds: …`): `doctor` reports
it, and a run does not start. A command-line flag goes before the file.

```jsonc
"orchestrator": {
  "harness": "opencode",              // opencode | claude – one harness for the whole run (--harness)
  "maxParallel": 1,                   // 1 to 4 stories at the same time (--parallel)
  "limits": {
    "maxStories": 6,                  // stories a run may start (--max-stories)
    "maxFixRounds": 3,                // returns to the builder per story (a red gate, findings, a conflict); then the story blocks as fix-rounds
    "maxFailures": 3,                 // blocked stories in a row; then the run stops (max-failures)
    "gateFoundation": true,           // stop after a merged tech-task, before the first story that is none, so you can look at the foundation
    "budgetUsd": null,                // cost limit, checked before a story starts (--budget-usd)
    "budgetTokens": null,             // token limit, the same way
    "stepTimeoutMinutes": 60,         // one builder or reviewer step
    "gateTimeoutMinutes": 20,         // one gate command and one setup command
    "rateLimitWaitMinutes": 60,       // the longest total wait for a rate limit
    "usageLimitWaitMinutes": 330      // the longest wait for a usage limit with a known reset; 0 never waits
  },
  "steps": {                          // model and effort per step and harness; null = what the agent file or OpenCode names
    "implement":         { "opencode": null, "claude": null },   // or { "model": "provider/model", "effort": "high" }
    "code-reviewer":     { "opencode": null, "claude": null },
    "acceptance-tester": { "opencode": null, "claude": null }
  },
  "claude": { "permissionMode": "dontAsk" },   // dontAsk | acceptEdits
  "worktree": {
    "root": null,                     // where the worktrees go; null = ../.<repo>-worktrees (relative to the repository)
    "setup": null,                    // commands that set up a worktree; null = commands.install when there is a package.json
    "copy": []                        // git-ignored files copied into every worktree, e.g. [".env.test"]
  },
  "gates": {
    "exclusive": true,                // never run the gates of two stories at the same time
    "e2e": false                      // run verify.ts with --e2e
  },
  "finish": {
    "push": true,                     // push the integration branch (--no-push turns it off)
    "pullRequest": true               // open the pull request with gh
  }
}
```

`steps` takes a model only as you would pass it to the harness: `provider/model` for OpenCode. A step without a named model uses the
agent file's (`agents` in the profile, *Models and effort of the agents*) or OpenCode's configuration. `setup.envFile` names an
environment file of the project; `--check` warns when `worktree.copy` does not list it. A setup that leaves the worktree dirty (a
rewritten lock file) fails the story's setup.

**What earlier runs found.** A story's prompts name what builders and reviewers of the same feature reported about it, in this run or
in an earlier one in the same checkout.

### Questions and answers

As soon as a story blocks, and when the run ends, the run writes its questions to `.kataster/questions-<run>.md` in your checkout
(ignored by git). It holds what the builder asked, the `domain` and `product` questions of every review round (merged stories
too) and, for a story a review or the round limit stopped, a question of the orchestrator's own: `A` one more fix round, `B` accept
the finding and merge – with a merge blocker, or where there is nothing to accept (red checks, a conflict), `B` sends the story back to
planning instead.

Write after `**Answer:**` (`ok`, a letter, your own words or `talk`), then run `kataster staffellauf answers` in a terminal of your own
(`answers <run>` for another run than the latest with open questions). A story goes on when every question that blocks it is answered.
`spec` blocks are never continued – rework the story with `/review-stories`; a story blocked by a crashed step or a failed setup
waits for `kataster staffellauf retry ST-NNN`.

While the pull request is open the same run goes on; once the integration branch is merged, the continued stories are built afresh in
a new run from the new base. Applied answers land in `docs/stories/OPEN_QUESTIONS.md` on the integration branch; where a merged branch
continues no story, the rows are printed for you to paste. What you decided stands in every later full prompt of the story, the
reviewers' included, and an accepted finding is not raised again. A new run keeps the cost budget and counts from zero; in the same run
a used-up budget refuses the answers that would continue a story until `--budget-usd <n>` raises the limit of the run.

**Changes that are yours to make.** A builder whose criterion asks for a change to the glossary, an ADR, a feature spec or another
story makes it in a commit of its own. Before the gates the orchestrator takes such changes (the glossary files, `docs/adr/`,
`docs/features/`, the story files of other stories and any other of `.claude/`, `.opencode/`, `AGENTS.md`, `CLAUDE.md`,
`docs/stories/OPEN_QUESTIONS.md`) off the branch – commits and working tree – and keeps them as a patch,
`.claude/state/orchestrator/<run>/proposals/st-NNN-<n>.patch`. The story goes on without them, no fix round is lost, and the reviewers
count them as made. They are in no merge: the end of the run lists each patch with the command
`git -C <integration worktree> apply --3way --index <patch>`; commit and push the result before you merge the pull request. A story
whose file another story proposes to change does not start in that run.

### Interrupting, resuming, retrying

- **Ctrl+C** once: the step in hand ends, its result is kept, nothing new starts. Twice: the step is stopped. **A third time** the
  command ends the harness processes and the gate commands it started – they have process groups of their own – and quits at once
  (exit 130).
- **`kataster staffellauf resume [<run>]`** goes on where the run is – after Ctrl+C, a crash, a `kill -9`, an expired login or a failed
  push. It takes the run's harness and limits, ends the processes a killed run left behind, aborts a half-done merge and stashes what a
  cut-off step left in a worktree (it never resets or cleans one). A story that is merged already is not merged again. `resume`
  refuses once the integration branch is merged, for a run that is `finished` (use `answers` and `retry`), and while a story is under
  way with the cost budget used up (`--budget-usd <n>` raises it).
- **`kataster staffellauf retry ST-NNN`** takes the newest run in which the story is blocked and tries it again: after a failed setup
  or step, a red gate, or findings that stayed open – the builder is told again what it still owes. A story that waits for an answer goes
  through `answers`; one blocked as `spec` is reworked with `/review-stories`. A story you finished by hand on its branch goes through the
  gates, the merge and the books with `retry` as well; protected changes belong on the integration branch then, not on the story branch.
- **A leftover worktree.** A new run (also `--check` and `--dry-run`) refuses, before the base is verified, a story whose branch is
  checked out in another worktree – mostly one an earlier run left for a blocked story. The error names the worktree and what frees
  it: `kataster staffellauf retry ST-NNN`, `answers` or `resume` for that run, else git. `--stories` leaves the story out.
- **Only one driver at a time.** The claim is `.claude/state/orchestrator/driver.json` (process ID, host, time). A claim of another
  host – also of this machine under an earlier hostname – counts as alive only while a run of the checkout is `running`; delete the
  file when no `kataster staffellauf` runs on that machine. A second one is refused while the first is alive. The story marathon and the adopt marathon refuse
  to start while an orchestrator run is `running`, and the other way round.

### Parallel stories

`--parallel n` (1 to 4; `orchestrator.maxParallel`, default 1) builds up to n stories at the same time, each in a worktree of its own.
A story's **`touches:`** (paths or globs) and its aggregate decide what may run together: stories whose paths overlap wait for each
other, and a story without `touches` – and every `tech-task` – runs alone. Say what a story changes, a module folder rather than single
files; what it changes beyond that is a note in the summary. Tests are not listed – every story changes them: a test path in
`touches` holds no other story up, and a changed test is no deviation. Merges go one after the other, each after a rebase and a gate run of its
own.

Every story runs in a **slot** (`KATASTER_SLOT`, 0 to n-1, in the environment of its steps and gates, next to `KATASTER_ORCHESTRATED`,
`KATASTER_RUN` and `KATASTER_STORY`): use it for ports and test databases of your own. `orchestrator.gates.exclusive` (default `true`)
keeps the gates from running two at a time. A project with one fixed test database stays at `--parallel 1`. A usage limit holds up all
stories until the reset; Ctrl+C lets every step in hand end. The default stays 1 until parallel runs have been measured.

### Limits, cost and budget

- **Rate limits.** A rate limit is waited out (the harness's hint, else 1, 2, 4 … minutes) up to `limits.rateLimitWaitMinutes` (60) in all.
  A provider that is down for a while (a 5xx) is waited for in the same way.
- **Usage limits.** A limit whose reset is further away than that is a subscription's usage limit: the run waits until the reset, up to
  `usageLimitWaitMinutes` (330; `0` never waits), says so in the terminal and in `status`, and Ctrl+C ends the wait at once. A later
  reset, or a limit that is back right after the wait, stops the run with the reset time – go on with `kataster staffellauf resume`.
  After either wait a step that had reached a session starts in a new one with the full prompt: the builder finds its work in the
  worktree, a review begins again.
- **Cost and budget.** `--budget-usd` (`limits.budgetUsd`; `budgetTokens` for tokens) is checked before a new story starts, not between
  the steps of one. With Claude Code it is also passed to every call as `--max-budget-usd`, with what is left of it. Where the harness
  reports no cost, or 0 for tokens it used (OpenCode with a subscription), the cost is computed from `metrics.prices` or the built-in
  Claude list, for the model `orchestrator.steps` names. A step without a named model or a price does not count; `--check` warns about
  those when a budget is set. `kataster staffellauf resume`, `answers` and `retry` take `--budget-usd <n>` as the new limit of the run.
- **Stories and failures.** `maxStories` bounds a run; `maxFailures` stops it after that many blocked stories in a row. `answers`,
  `resume` and `retry` take `--max-stories <n>` as the new limit of the whole run, the stories it has started included.
- **Metrics without markers.** The orchestrator knows every step's model, session, time, wait and tokens, so it writes the story's
  `docs/stories/metrics/ST-NNN.json` itself, with the books of the merge (`ST-NNN: done`): one entry per model step, a `steps` list with
  the gates and the merge as well, and the reviews. `story-metrics.ts report` shows a story's steps and, over all stories, cost, tokens and
  time per kind of step with their share, the stories that needed no fix round and the time spent waiting for a limit. With
  `artifacts.commitMetrics: false` the file stays in your checkout. `kataster staffellauf export <run> --out <dir>` writes the sessions of
  the run in the `kataster.run` format (*Run export*) – one file per session, a builder's session over several rounds is one – and an
  `index.json` that names story, step, round and file of every model step; a session that is not found is a warning.

### How a story goes through

A story goes from `ready` to `done` on the integration branch `staffellauf/<date>` (a run started with 0.15.0 is on
`marathon/<date>`; it resumes and finishes as before):

1. **Lane.** The story's `type` and `risk` give its lane: `fast` (`chore`/`task` with `risk: low`) has no review, `light` has the code
   reviewer, `full` the code reviewer and then the acceptance tester, each in a new session. A builder that reports a risk the lane did
   not cover raises the lane to `full`; a lane only goes up.
2. **Build.** A worktree and a branch, then the builder step: code, tests and ticks, committed. It keeps no books.
3. **Gates**, in this order: `protected-paths`, `committed`, `spec-unchanged`, `criteria` (every item has evidence: a test, a file in the
   diff, or – for `chore` and `task` only – a note) and `verify` (your lint, typecheck and test commands). A red gate sends the story back
   to the builder with the output; that is a fix round. A red test step is retried per failed test file, once; a test that turns green is
   *flaky*: the step is green, and the run logs it in `docs/stories/metrics/flaky.jsonl` – written on the integration branch with
   `ST-NNN: done`, never on a story branch.
4. **Reviews are JSON.** A reviewer answers with one JSON object (`code-reviewer` and `acceptance-tester` write no file in this mode); the
   orchestrator numbers the findings (`CR-1`, `AT-1`, …), decides what follows – a fix pass, the merge or a block (`decideReview`; the
   reviewer's own verdict can only make it stricter) – and renders `docs/reviews/ST-NNN-code-review.md` / `-acceptance.md` in the table form of
   the marathon from its own state, committed as `ST-NNN: review round <n>` (only written with `artifacts.commitReviews: false`) and
   rendered again before the merge. A re-review gets the whole diff, the earlier findings with what the builder said, and – when the
   branch was neither rebased nor merged since – what changed since the reviewer's last review. A merge blocker is never accepted.
5. **Update and merge.** The branch is brought up to date with the integration branch (rebase; a story whose branch holds a merge commit
   is updated by merge from then on), the gates run again, then `git merge --no-ff`. The bookkeeping (`done`, backlog, repository map) goes
   into the commit `ST-NNN: done`.
6. **A conflict is a round of its own.** If the rebase stops on a conflict, it is aborted and the same update is tried as a merge
   (`git merge --no-commit --no-ff`): that merge names the files that really conflict, and where it runs clean – a change the branch
   reverts itself breaks only a rebase – the orchestrator commits it and goes on to the gates, no builder involved. Otherwise the builder
   resumes in the worktree with the conflict standing, resolves it, stages the files by name and finishes with `git commit --no-edit`; the
   gates then refuse a merge that is not finished (`committed` is red, the open files are named) and committed conflict markers. A
   conflict counts as a fix round; when the rounds are used up the story is blocked, the merge is aborted and the worktree stays.
7. **The finish.** When the run ends with at least one merged story and a green base, the integration branch is checked once more
   (`verify.ts` without `--reuse`, log `final-verify.log`), `summary.md` is written next to `run.json` (merged and blocked stories, open
   questions, decisions made with a default, interactions found, minors, refused commands, flaky tests, time, tokens and cost per story and
   step; paths and secrets are redacted, `@name` and `#12` are defused), `staffellauf/<date>` is pushed with `git push -u origin` (never
   `--force`, never the default branch, never the base branch) and a pull request against the base branch (`--base`, else the default
   branch) is opened with `gh` – or the open one of the branch is edited – whose text is the
   summary (cut at 60 000 characters; the file stays whole). The pull request is never merged. A red final check does not stop the run:
   the status is still *finished*, the pull request is a **draft**, and the first line of the summary says so. Without a remote `origin`
   nothing is pushed and no pull request is opened – one line in the summary and in the terminal, no error. `--no-push` (or
   `orchestrator.finish.push: false`) keeps the run local; `orchestrator.finish.pullRequest: false` or a `review.pullRequest` other than
   `gh` pushes without a pull request. The integration worktree stays.

**A run that leaves something open.** The end of the run names every blocked story and, under *Waiting*, every ready story that was
not started because it waits – directly or through others – for a blocked story or one that another story proposes to change (a story
that is only beyond a limit is not one of them). Such a run is `finished`, pushes and opens its pull request for what merged, and exits 3:
go on with `answers` or `retry`, not `resume`, which refuses a finished run.

### When something goes wrong

The terminal and `kataster staffellauf status` show a *stop reason* when the run stops and a *block kind* when a story is blocked.

| What you see | Why | What to do |
|---|---|---|
| `error: …` from `--check` or at the start; nothing is built | A check failed: Node older than 22.18, `.claude/` not committed, `.claude/node_modules/yaml` missing, a configuration error, another driver or a marathon running, or the harness is not set up | Read the line, fix what it names, run `--check` again |
| The run ends at once, exit 1, `integration-red`: *the base is red before the first story* | `verify.ts` fails on the integration branch, or the install fails – no story would pass | Fix the base on the branch the run starts from, start again. `--check` and `--dry-run` do not catch this |
| `start claude once … and accept the trust dialog`, or a warning *no allow rule for …* (Claude Code) | The repository is untrusted – its allow rules are ignored – or a rule is missing, or only in `settings.local.json` (a worktree does not have it) | Trust the repository, add the rule to a committed `.claude/settings.json` (*Setup and permissions*) |
| A story blocks as `step-failed` or `invalid-output`; *Refused commands* in the summary | A step crashed or timed out twice, its JSON was invalid after one retry, or it was refused a command nobody can allow in an unattended run (OpenCode) | Add the rule the summary suggests, or read `.claude/state/orchestrator/<run>/steps/`; then `kataster staffellauf retry ST-NNN` |
| The run stops: `harness-unavailable` – *the harness refused the login* | The login of the harness expired or is wrong; no story is blocked for it | Log in again, then `kataster staffellauf resume` |
| `harness-unavailable` – *rate limit* or *usage limit until …* | The rate limit did not lift within `rateLimitWaitMinutes`, or a usage limit resets later than `usageLimitWaitMinutes` allows | Wait for the reset time the message names, then `kataster staffellauf resume` |
| A story is blocked as `question`; `.kataster/questions-<run>.md` | The builder needs a decision the spec does not make | Answer after `**Answer:**`, run `kataster staffellauf answers` |
| A story is blocked as `spec` | The builder found the story wrong or contradictory | Rework it with `/review-stories`; it is never continued from here |
| A story is blocked as `fix-rounds` or `still-open` (or `review-block`) | `fix-rounds`: `maxFixRounds` returns to the builder were not enough (a red gate, findings, a conflict). `still-open`: the same finding survived its fix round. `review-block`: a reviewer says it cannot be solved within the story | The questions document asks: `A` one more round, `B` accept and merge (never with a merge blocker). Answer, then `answers`; or rework the story |
| *Proposed changes* and patch files in the summary | A builder changed what is not its to change (the glossary, an ADR, a feature spec, another story, `.claude/`, `AGENTS.md`, …) – the run set it aside | Apply each patch as the summary says, commit and push before you merge the pull request |
| Ready stories listed under *Waiting*; exit 3 | A story waits for a blocked story, or for a story whose file another story proposes to change | Unblock the story it waits for (`answers`, `retry`); the others start in the next run |
| The run stops: `integration-red` after stories were built | A merge changed the integration branch in a way the run did not expect (the trees differ, or the bookkeeping failed). Nothing is repaired | Look at the integration worktree and fix the branch by hand; `kataster staffellauf resume` when it is as it should be |
| The run stops: `finish-failed` | The push or the pull request failed (no rights, no `gh`, no network); the stories stay done | Fix the cause, then `kataster staffellauf resume` – it tries only the finish again |
| The run ends at a limit: `max-failures`, `budget`, `foundation-gate`, `max-stories` | Blocked stories in a row, the cost budget, a merged `tech-task` before the first other story, or the number of stories | The run is `finished` and opens its pull request for what merged. Look at what is blocked or at the foundation, merge, then start a new run (`kataster staffellauf`), with a higher limit if you want; `answers` and `retry` take `--max-stories <n>` where a story is blocked. Only where a story was still under way is the run `stopped`: `resume` |
| The run ends `finished` with exit 3 | A story is blocked, or stories wait for one; the pull request is open for what merged | `answers` or `retry` – not `resume` |

Two stop reasons are no problem: `nothing-left` (no story is left that can start) and `interrupted` (Ctrl+C). The block kinds are `question`, `spec`, `review-block`, `still-open`, `fix-rounds`, `invalid-output`,
`step-failed` and `setup` (a worktree, an installation or the story's status failed – `retry`).

### Exit codes

0 finished with every story merged (also with a red last check, which makes the pull request a draft) · 1 error – also a red base
before the first story · 2 wrong use · 3 stopped (`kataster staffellauf resume` goes on) – also when the push or the pull request failed – or
finished with a story blocked or waiting for one (`answers` and `retry` go on; the run is finished, `resume` refuses it). A run stops,
rather than blocking a story, when the harness refuses the login or the rate limit does not lift, when you press Ctrl+C, or when the
integration branch is not what the run expects (`integration-red` – nothing is repaired).

## Marathon runs (experimental)

The recommended way to build stories unattended is `kataster staffellauf` (*Unattended runs*, above). `/marathon` stays as it is: the
same run steered by a model session in Claude Code or OpenCode.

> **Experimental.**
> - **Serial only:** one worker at a time (`--n` 1) – it may build a batch of up to four low-risk stories.
> - **The merge-blocker rules have not been through a real run yet** – only the test suite has exercised them.
> - **An unattended run needs narrowly scoped permissions** –
>   see [Permissions for an unattended run](#permissions-for-an-unattended-run) before you leave one alone.

`/marathon` turns the main session into the **orchestrator** of an unattended run. It builds nothing itself: story
after story it takes the next planned story, hands it to a `story-worker`, reads the worker's report, runs the
reviews, merges the story branch into the run's integration branch and verifies there. You get one pull request at
the end – and you merge.

```
/marathon                                   # 6 stories, 3 failures in a row, foundation gate on
/marathon --max-stories 10 --budget-usd 40  # more stories, with a cost budget from the story metrics
/marathon --stories ST-036,ST-037           # only these stories
/marathon --feature order-photos            # only the stories of this feature that are ready now
/marathon resume                            # go on with a run that was cut off – also from the other harness
```

**Start the session cheaply.** The orchestrator builds nothing and decides by script, so it does not need the
strongest model. Start it with `claude --model sonnet --effort medium` (in OpenCode: a Sonnet-class model of your
provider) and let the agents keep their own: the `story-worker` runs on Sonnet at `high`, the reviewers as in
[Models and effort](#models-and-effort-of-the-agents). The skill does not set a model itself – a skill's `model` and
`effort` hold only for the turn that runs it, and Claude Code documents nothing for an unattended run, so the
choice stays with the session you start. `CLAUDE_CODE_EFFORT_LEVEL`, if set, overrides the effort of the agents too.

- **Branches.** Every story gets its own branch, named by `repo.storyBranch` as in `/implement`; the integration
  branch is always `marathon/<date>`. A claim keeps the name its branch was given.
- **Serial.** One claim, one worker at a time; `marathon-plan.ts` still refuses `--n` > 1 until conflict keys exist.
- **Setup.** `marathon-state.ts start-run` cuts `marathon/<date>` from the default branch and writes the run's state:
  the limits (stories per run, failures in a row), the foundation gate and an optional token or cost budget.
- **Selection.** With `--stories` or `--feature` the run builds only those stories, in the usual order, and `resume` keeps the
  list – also when a story gets stuck. It refuses to start when a selected story depends on an unfinished one it would not build,
  and names it. The limit of 6 stories still counts: a larger feature needs `--max-stories`.
- **Per story.** Plan and claim → `story-worker` with `/implement --worker ST-NNN --base marathon/<date>` → the
  report decides: `blocked` and `returned-to-review` are escalated with their reason and the run goes on;
  `ready-for-review` starts the reviewers of the story's lane (`marathon-state.ts lane` names them; none in the
  fast lane). Blockers, majors, merge blockers and minors marked `fix now` go back to the worker in a fix pass –
  the same agent session where the harness can continue one, otherwise a fresh worker on the same branch; every
  other minor is noted in the summary. A pass for `fix now` minors alone is not reviewed again. A story has at most
  two fix passes: a finding that is new in a re-review gets the second, and only a finding the re-review marks
  `still open` – the same one survived its fix – or a third round escalates. A run creates no follow-up stories:
  only real product or domain questions are left for you. The worker's decisions reach the summary from its report
  – the orchestrator copies nothing. Then: merge into the integration branch, `verify.ts --reuse` there (the worker's green run stands when the merge changed no code), `done`, new
  glossary terms and `proposed` ADRs from the report (the orchestrator alone gives out ADR numbers), `BACKLOG.md`,
  metrics.
- **Batches.** A claimed story in the fast or light lane takes the `ready` fast- and light-lane stories that depend
  on it in a chain along – at most four (`--max-batch`, `1` turns it off). One worker builds them on one branch,
  each story with its own test titles and commits; one review, one verify and one merge for all, and the summary
  lists every story. A full-lane story is always built alone.
- **It stops** when nothing is left to plan, a limit or the budget is reached, the foundation tasks
  (`type: tech-task`) are merged and a different story is next, or `verify.ts` is red on the integration branch –
  then immediately, and nothing is repaired.
- **The end.** The integration branch is pushed and a pull request to the default branch is opened (a draft after a
  red verify) with the summary, every escalation with its reason, the open questions that need you, the possible
  merge blockers, the decisions taken with a default (one line each) and the metrics of the run's stories. Escalated stories keep their local story branch.
- **One writer.** `.claude/state/marathon.json` changes only through `marathon-state.ts` (`start-run`, `claim`,
  `review`, `result`, `escalate`, `release`, `resume`, `finish`; `status` and `summary` read): every write is locked
  and atomic, a stale lock is broken with a warning, a broken state file is an error and is never overwritten, and a
  hook blocks hand edits. `result … merged` is checked against git and the last verify run.
- **Resumable.** A claim without a running worker is orphaned. When its pass already handed in a report (kept in
  `.claude/state/marathon-reports/`), the resumed orchestrator reads it instead of starting another pass; otherwise a
  worker continues on the story branch – counted as a pass after a cut-off, never as a failure – or the claim is
  released when there is no branch. The state is a plain file at the same path for both harnesses, so a run started
  in Claude Code can be resumed in OpenCode and the other way round.
- **One session at a time.** Sessions outlive their terminal – OpenCode keeps running them in its background service.
  `start-run` and `resume` make the calling session the orchestrator, `worker.ts start` the calling worker the holder
  of its story (`.claude/state/marathon-lease.json`); the hooks pass the caller to the scripts. A replaced
  orchestrator or worker is refused by the scripts and blocked on every tool call by `marathon-guard.ts` (both
  harnesses) while the run runs, so two workers never build on one checkout. Scheduling work for later (cron,
  OpenCode automations) is blocked during a run as well.
- **Decided with a default.** A worker settles a technical detail the story and the conventions leave open (an error
  status for a body that is not JSON, the time zone of "today") with the conservative default and lists it in its
  report; it does not block on it. The pull request lists these decisions for the user to confirm. A domain gap – a
  value a scenario's outcome depends on that nobody named – still ends the pass `blocked`.
- **Reviews and map before the merge.** `result … merged` refuses a `domain`, `tech-task` or `spike` story without
  an accepting `acceptance-tester`, and a stale repository map: the orchestrator runs `repo-map.ts` after every merge.
- **Workers per harness.** Claude Code: `Agent` tool with `subagent_type: story-worker`, continued with `SendMessage`.
  OpenCode: `subagent` tool with `agent: story-worker`; the call returns a `sessionID` and the report arrives as a
  background result; the same tool with that `sessionID` continues the worker.

### Permissions for an unattended run

An unattended run waits at every permission prompt, and nobody is there to judge one. Allow what the run needs, and
nothing more. The workflow scripts are allowed in both harnesses already; the rest is yours to add:

| Allow | Deny |
|---|---|
| `git add`, `git commit`, `git merge`, `git switch`, listing branches | `git push` to the default branch, with `--force`, `--delete` or `--mirror` |
| `git push origin marathon/*` and `git push -u origin marathon/*` – no other push | `git reset --hard`, `git clean`, `git branch -d/-D`, `git switch --force` |
| `gh pr create` | `rm -r`, `rm -rf` |
| your test, lint, type-check and verify commands, each by name | installing packages (`npm install`, `npx -y`) |
| editing files inside the project | asking the user (nobody is there) |

In Claude Code these are `Bash(…)` entries in `permissions.allow` and `permissions.deny` of
`.claude/settings.json`, plus `Edit(/**)` and `Write(/**)` to allow and `AskUserQuestion` to deny; run it with `--permission-mode dontAsk`, which refuses what is not allowed instead of
waiting. It applies `allow` rules only once the folder is trusted. In OpenCode they are `shell` rules in
`.opencode/opencode.jsonc`, plus a `question` deny: put a `shell *` deny first, your allow rules after it and the denies last – the last
matching rule wins. A later upgrade never puts a rule where it would override yours: a rule a new version adds lands in front
of your `shell *` deny and does nothing until you move it behind it – `npx kataster doctor` names it. Your global
OpenCode config (`~/.config/opencode`) is not considered by the installer, and OpenCode applies the project's rules
after it. Do not use a blanket auto mode (`--auto`, bypassing permissions) for an unattended run. A `*` in
a rule matches any text, spaces included, so keep the denies even with narrow allows. Rules like these and the
Kataster hooks are guard rails, not a sandbox: whatever your allowed commands run (a package script, a test) runs
with your rights, so use a repository and credentials you can afford to have touched.

**An adopt marathon** (`/adopt --marathon`) needs less: `git add`, `git commit` and `git switch` (plus `git pull`
for its setup) and **no push at all**. The push (`git push -u origin adopt/*`), `gh pr create` and `gh pr edit` belong
to `/adopt answers`, which you attend, so a prompt there is fine. Three things to know:

- **OpenCode: the rules of an agent file apply after yours.** The installer writes your rules again after each
  `allow` of an agent file, so your `deny` wins there too (the `repo-analyst` allows the shell as a whole and gets
  all of them). After you change your OpenCode rules, run `kataster upgrade`; `doctor` warns until you do.
- **OpenCode** has not run an adopt marathon unattended yet.
- **Claude Code protects `.claude/`.** Its documentation of
  [protected paths](https://code.claude.com/docs/en/permission-modes#protected-paths) says that `dontAsk` mode denies
  a write there and that no `allow` rule changes it – tried with Claude Code 2.1: the Write tool is refused, an
  allowed script is not. A concept slice is documented in `.claude/rules/<slug>.md`, so the drafter fills a copy in
  its work directory and `slice-doc.ts <slug> --from <file>` writes the text; the `paths:` of the document stay as
  `slice-doc.ts` created them.

In Claude Code's `dontAsk` mode a command with a heredoc may be refused, so the skills pass JSON to the scripts as files
under `.kataster/details/`. In OpenCode, `.opencode/opencode.jsonc` ships `"automations": false`: an automation runs
later, outside the session's permissions – in a test run an agent used `automation.create` to get around its shell
rules. Set it to `true` if the project wants automations; an upgrade keeps the value. During a run the guard blocks
creating one either way.

## Story metrics

`/shape`, `/feature`, `/review-stories` and `/implement` mark their phases, and the hooks collect tokens and time
per story – in Claude Code and OpenCode alike, for the main session and every subagent:

```bash
node .claude/skills/metrics/scripts/story-metrics.ts report                  # stories, features, size vs. actual
node .claude/skills/metrics/scripts/story-metrics.ts report --story ST-012   # phases of one story
node .claude/skills/metrics/scripts/story-metrics.ts report --feature order-photos --since 2026-11-01
node .claude/skills/metrics/scripts/story-metrics.ts report --as-model <model>  # the same tokens at another model's prices
```

- **Stored** (append-only, committed unless `artifacts.commitMetrics` is `false`): `docs/stories/metrics/ST-NNN.json` and `feature-<slug>.json` – one entry per
  phase pass, stream and model with raw tokens (input, output incl. reasoning, cache read, cache write), `harness`,
  `model`, agent time and user wait time. Tokens outside every phase are `unassigned`: a worker's stay on its story, the rest is the session's own pot (`unassigned.json`).
- **Derived** by the report: cost – for the Claude models from a built-in list of API list prices (the report says
  which models and from which day; a subscription is not billed per token), for everything else and for your own
  rates from `metrics.prices` in `.claude/project.json` (USD per million tokens per model; a model with neither
  shows `–` and a warning) – and the feature's spec cost split across its stories by scenarios or checklist items.
  Tokens show in two columns: `Uncached` (input, cache writes, output) and `Cached` (cache reads). The report also
  lists the test files `verify.ts` found flaky.
- **Trend:** from six stories on, the report groups them in the order they were started – cost, requests per story,
  tokens per request and the repository's tracked files – so a story that gets more expensive shows whether its
  context grew or it took more steps.
- **On another model:** `--as-model` prices the same tokens at another model's prices. A calculation, not a forecast –
  another model takes other steps.
- **Sources:** the Claude Code transcripts (including `subagents/`) and the OpenCode database (read-only, child
  sessions included). Markers and wait events live in `.claude/state/metrics/` and are not committed.

Details: [`.claude/skills/metrics/SKILL.md`](.claude/skills/metrics/SKILL.md).

## Run export

`kataster export-run` writes one agent session as a JSON file – what happened, in order, with times and tokens. It
is made to be published: another tool can show it, replay it or count in it. The session needs no story and no
marker, and it may come from any project; only the command has to run in a repository with Kataster installed.

```bash
kataster export-run --session 3f0c…e1 --out run.json                    # a session id – Claude Code or OpenCode
kataster export-run --session ~/.claude/projects/-work-shop/3f0c…e1.jsonl --out run.json   # a transcript file
kataster export-run --session ses_… --harness opencode --db ./opencode.db --out run.json
kataster export-run --session 3f0c…e1 --out run.json --redact "Contoso" --redact my-handle
kataster export-run --session 3f0c…e1 --out run.json --repo .           # commits get their files and diffs from git
kataster export-run --session 3f0c…e1 --out run.json --include-harness-files   # keep the content of ~/.claude calls
```

The same adapters as the story metrics read the session: the Claude Code transcript with its `subagents/`, or the
OpenCode database with its child sessions (the storage of OpenCode 2.2 and later; a session of 1.x is refused).

### The format (`kataster.run`, version 2)

The schema is [`.claude/skills/metrics/schema/run-export.schema.json`](.claude/skills/metrics/schema/run-export.schema.json)
– standard JSON Schema, every field described. The format knows no consumer: it holds nothing about how a run is
shown.

```jsonc
{
  "format": "kataster.run", "version": 2,
  "generator": { "name": "kataster", "version": "0.9.0" },
  "run": {
    "harness": "claude-code", "harnessVersion": "2.1.332", "models": ["claude-opus-5-5"],
    "start": "2026-11-20T10:00:00.000Z", "end": "2026-11-20T10:05:08.000Z",
    "durationMs": 308000, "workMs": 68000, "userWaitMs": 240000,
    "tokens": { "input": 35, "output": 362, "reasoning": 40, "cacheRead": 23300, "cacheWrite": 500, "cacheWrite1h": 500 }
  },
  "streams": [
    { "id": "main", "parent": null, "agentType": "main", "model": "claude-opus-5-5", "start": "…", "end": "…",
      "durationMs": 308000, "workMs": 68000, "userWaitMs": 240000, "tokens": { } },
    { "id": "sub-1", "parent": "main", "agentType": "code-reviewer", "model": "claude-haiku-5-5", "…": "…" }
  ],
  "events": [
    { "seq": 0, "stream": "main", "at": "2026-11-20T10:00:00.000Z", "durationMs": 0, "type": "prompt", "text": "Add a discount …" },
    { "seq": 1, "stream": "main", "at": "…", "durationMs": 2500, "type": "thinking", "step": 1, "model": "claude-opus-5-5", "tokens": { } },
    { "seq": 2, "stream": "main", "at": "…", "durationMs": 1000, "type": "text", "step": 1, "text": "I'll read src/order.ts first." },
    { "seq": 4, "stream": "main", "at": "…", "durationMs": 10000, "type": "tool", "step": 2, "model": "…", "tokens": { },
      "tool": "Bash", "kind": "shell", "command": "NODE_ENV=<redacted> npm test", "status": "ok",
      "output": { "text": "> shop@1.0.0 test\n…\nℹ fail 0\n", "truncated": true, "lines": 69, "chars": 2551 } },
    { "seq": 4, "stream": "main", "at": "…", "durationMs": 3000, "type": "tool", "step": 4, "tool": "Bash", "kind": "shell",
      "command": "cat > src/a.py <<'PY'\n…\nPY\npython3 src/a.py", "commandTruncated": true, "commandChars": 4210, "status": "ok" },
    { "seq": 6, "stream": "main", "at": "…", "durationMs": 0, "type": "commit", "step": 4, "subject": "Add discount",
      "message": "Add discount\n\nTen percent on the order total.", "hash": "1a2b3c4", "match": "hash",
      "stats": { "files": 1, "additions": 2, "deletions": 1 },
      "files": [ { "path": "src/order.ts", "status": "modified", "additions": 2, "deletions": 1, "truncated": false,
                   "diff": "--- a/src/order.ts\n+++ b/src/order.ts\n@@ -1,1 +1,2 @@\n…" } ] },
    { "seq": 5, "stream": "main", "at": "…", "durationMs": 1000, "type": "file-change", "step": 3, "tool": "Edit",
      "path": "src/order.ts", "operation": "edit", "diff": "--- a/src/order.ts\n+++ b/src/order.ts\n@@ -1,1 +1,2 @@\n…",
      "truncated": false, "additions": 2, "deletions": 1 },
    { "seq": 7, "stream": "main", "at": "…", "durationMs": 20000, "type": "subagent-start", "step": 5, "tool": "Agent",
      "agent": "sub-1", "agentType": "code-reviewer", "prompt": "Review src/order.ts in <workdir>." },
    { "seq": 10, "stream": "main", "at": "…", "durationMs": 0, "type": "subagent-end", "agent": "sub-1", "status": "ok",
      "result": { "text": "No findings.", "truncated": false, "lines": 1, "chars": 12 } },
    { "seq": 13, "stream": "main", "at": "…", "durationMs": 60000, "type": "wait", "reason": "question" }
  ]
}
```

- **Events** are ordered by start (`at`) and numbered (`seq`); `durationMs` is how long each took, 0 for a point in
  time. Events of different streams overlap – a subagent's own events sit in its stream (`sub-1`), between the
  `subagent-start` and `subagent-end` of the stream that started it.
- **Types:** `prompt` (what the user typed), `text` (what the agent said), `thinking` (model time without output –
  the reasoning text is never exported), `tool` (a call with its command or arguments and its output, cut to
  `--max-output` characters: the beginning and the end), `file-change` (one file an edit tool changed, as a unified
  diff, cut to `--max-diff` lines), `commit` (a `git commit` of a shell call), `subagent-start`, `subagent-end`, and
  `wait` (`prompt`, `question` or `permission`).
- **Commits:** a `git commit` in a shell command is a `commit` event at the end of the call, next to the call's
  `tool` event. Subject, message, hash and statistics come from the repository when `--repo` is given, else from
  what git printed (`[main 1a2b3c4] Subject`, the `3 files changed` line) and from the command (`-m`, a heredoc);
  a field no source names is left out. `--repo <dir>` adds `files`: each file of the commit against its first
  parent with status, line counts and a unified diff, cut per file to `--max-diff` lines. `match` says how the
  event was assigned to a commit: `hash` (the hash git printed), `subject` (exact subject, commit time within the
  session, searched in every ref and in the reflog – several candidates: the one made during the call, else the
  earliest, so the commit of the call comes before a later squash of it; each commit is used once), `not-found`, or
  `no-repo` (no `--repo`). Failed, `--dry-run` and "nothing to commit" calls are no commit. Author, committer and
  the repository's path are not exported.
- **Long commands:** a shell `command` is cut to `--max-command` characters (default 1000): the body of a heredoc or
  an inline script goes first, the first line stays. `commandTruncated` and `commandChars` (the length of the whole
  command) say so.
- **Tokens per step:** a *step* is one model response – the harnesses count tokens per response, not per block.
  Every event of a response carries its `step`; the first of them carries the `tokens` and the `model`. The tokens
  of the events add up to `run.tokens`. The token fields mean the same as in the story metrics.
- **Working and waiting:** `run.workMs + run.userWaitMs = run.durationMs`. The run waits for the user while a
  stream waits – an open question, a permission prompt, the gap between the end of a turn and the next prompt – and
  no other stream works. Permission prompts are known from the wait events the hooks log; a Claude Code session
  that ran without Kataster counts them as working time.
- **A tool is named twice:** `tool` is its name in the harness (`Bash`, `shell`), `kind` what it does (`shell`,
  `read`, `search`, `edit`, `write`, `web`, `subagent`, `question`, `other`) – the same for both harnesses.
- **Limits of the sources:** only an edit tool leaves a diff; a change made through the shell (a formatter, `sed`)
  is a `tool` event – once it is committed, the `commit` event brings it. OpenCode's `write` keeps no previous content: its diff lists the new content as additions and
  is marked `partial`. In Claude Code the duration of a `text` or `thinking` event is the time since the previous
  line of the transcript; tool durations are measured in both harnesses.
- **What changed against version 1:** a new event type (`commit`), shell commands cut by default, and events
  without content (`withheld`). No field of version 1 changes its type or meaning; a reader of version 1 rejects
  the new file because of the version alone.
- **Nothing else is exported:** no field carries an id of the harness (session, account, tool call) – streams are
  called `main`, `sub-1`, ….

### Redaction

The file is redacted before it is written – every string that came from the session, the keys of a tool's
arguments included:

| What | Becomes |
|---|---|
| Known secret formats – tokens of AWS, GitHub, Anthropic, OpenAI, Slack, Stripe, Google and npm, JWTs, private key blocks, `Bearer …`/`Basic …`, credentials in a URL, `password: "…"` and the like | `<secret:kind>` |
| The value of every `NAME=value` assignment (upper-case name) – the name stays; harmless ones such as `NODE_ENV=test` too | `NAME=<redacted>` |
| The values of the exporting shell's own variables whose name says they are secret (`…TOKEN`, `…KEY`, `…SECRET`, `…PASSWORD`, …) | `<env:NAME>` |
| The session's working directories | a path below becomes relative, the directory itself `<workdir>` |
| Home and temp directories | `~`, `/home/<user>`, `C:\Users\<user>`, `<tmp>` |
| The user name of the machine and of the session's paths, as a whole word (also with digits behind it), and e-mail addresses | `<user>`, `<email>` |
| The session's own ids, where a tool printed them, and the ids of other sessions: OpenCode ids (`ses_…`), a UUID behind a key or flag that names a session (`sessionId`, `--resume`), a UUID that names a transcript (`<id>.jsonl`, `<id>/subagents`) and every id of a Claude Code session on this machine. Not every UUID – ids in a project's test data stay | `<session>` |
| Whatever you pass with `--redact <text>` (repeatable) – a customer, a host, an organisation, a handle | `<redacted>` |

An absolute path outside these roots stays (`/usr/bin/env`, a route such as `/api/orders`): it identifies nobody.

**Private harness files.** A call on a file in `~/.claude` (memory, settings, the transcripts of every project),
`~/.claude.json` or OpenCode's data, config, state and cache directories keeps its place in the run and loses its
content: the output is left out, the path becomes `<harness-file>`, and the event says `"withheld": "harness-file"`.
A shell command that names such a path is withheld as a whole, because what it writes stands in the command. The
`.claude/` of the project is project content and is not affected. `--include-harness-files` exports these calls
with their content; the redaction above still runs over it.

Then the finished document is read once more. **If a known secret pattern is still there, the export stops with
exit 1, names the pattern and the place – never the secret – and writes no file.** There is no option to turn
either step off.

The redaction knows patterns, not what is confidential to you: a customer's name in a prompt, an internal host, a
handle that differs from your user name. Read the file before you publish it, and name such texts with `--redact`.

The export is yours to start. Its script (`.claude/skills/metrics/export/export-run.ts`) is not among the commands
Kataster pre-approves for the agents: it reads any session on the machine and writes where it is told, so an agent
that runs it is asked first.

## Upgrading

```bash
npx kataster upgrade
npx kataster doctor
```

`upgrade` replaces workflow files, keeps project content (`CONTEXT.md`, `docs/`, `project.json`) and refuses to
overwrite files you changed locally – it lists them instead. `--force` overwrites and writes a backup to
`.kataster/backup/`, and the list says which of them the new version changed (those need a merge by hand). The same
holds for the Kataster block in `AGENTS.md`: an edit inside it is kept as a conflict. A file you deleted stays deleted – a docs skeleton `README.md` you do not want, for example; `upgrade --restore` brings such files back, and `doctor` fails if
another workflow file still uses one.

The tooling in `.claude/` is installed with the project's package manager (`stack.packageManager`, else
`repo.tooling.manager` in `project.json`):

| Manager | Install command | Lock file |
|---|---|---|
| npm, and everything not listed here (yarn included) | `npm install --prefix .claude --no-audit --no-fund` | `.claude/package-lock.json`, shipped |
| pnpm | `pnpm install --dir .claude --ignore-workspace` | `.claude/pnpm-lock.yaml`, written by pnpm |
| bun | `bun install --cwd .claude` | `.claude/bun.lock`, written by bun |

A pnpm or bun project gets no npm lock file, and `upgrade` removes an unmodified one. The lock file your manager writes
into `.claude/` is yours to commit.

**An upgrade never loosens your permissions.** Your `deny` rules always win, and your `ask` rules yield only to
Kataster's own scripts. In OpenCode, where the last matching rule wins, a Kataster rule that would override one of
yours is added in front of it, or left out when yours stands in another config file; the upgrade lists these and
`doctor` says what does not work because of them. A `.claude/settings.json` that is not plain JSON is left untouched –
fix it and run the upgrade again. The rules of an OpenCode agent file come after every config file, so each `allow` in
one is followed by your rules, cut down to what that `allow` covers – marked `# from your OpenCode config`. Your global
OpenCode config (`~/.config/opencode/`) is not read. After you change your OpenCode rules, run `kataster upgrade`;
`doctor` warns until you do.

Project content includes `docs/workflow.md` and the context maps. An upgrade does not rewrite them; compare
`docs/workflow.md` with `templates/docs/workflow.md` if you want the new rules in an existing project. The schema
changes are additive: an aggregate without `status` is `target`, a missing `context-map.as-is.md` or gap register is
not an error, and the new checks are advisory until the artifacts exist.

## Design notes

- **`.claude/` is the source of truth.** OpenCode and Claude Code share skills, agents and hooks; `.opencode/` is an
  adapter, not a second workflow.
- **Plain Node, no build step.** Hooks and validators run on Node 22.18+ with one runtime dependency (`yaml`).
- **Generated files stay generated.** `BACKLOG.md`, `DONE.md` and `event-storming.md` are rendered; edit the sources.
- **The backlog is local by default.** One Markdown file per story; no issue tracker required. GitHub Issues and Jira
  are opt-in, and `docs/stories/` stays the mirror that validation and traceability run on.
- **Finished stories can move out of the way.** `node .claude/skills/user-stories/scripts/archive-stories.ts` lists the `done` and
  `superseded` stories, `--write` moves them to `docs/stories/done/`, rewrites the links below `docs/` and prints the commands for the
  commit. They still count for dependencies, scenarios, `kataster q` and the sync. Nothing moves by itself.

## Name

The name is a historical reference, not a domain: the workflow has none of its own. Everything project-specific
was removed when the package was extracted – the examples are neutral, the stack is detected, and the language is
yours.

## Contributing

The toolkit is maintained in the open: bug reports, a skill that fills a real gap and sharper prompts are welcome.
[CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the payload rules and the release process;
[SECURITY.md](SECURITY.md) is the way to report a vulnerability privately. Participation is covered by the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Credits

Kataster stands on other people's work:

- **Matt Pocock** – [skills](https://github.com/mattpocock/skills), [aihero.dev](https://www.aihero.dev). The grilling
  interview (`grilling`, `grill-me`, `grill-with-docs`), test-driven development (`tdd`), the deep-module vocabulary
  (`codebase-design`), the architecture survey (`improve-codebase-architecture`), the throwaway prototype
  (`prototype`), the research skill (adapted: read-only researcher, source tiers, expiry, grilling integration), the
  retro, the domain-modeling discipline and `writing-for-agents` come from his skill repository – partly adapted,
  partly copied verbatim under MIT. The per-file mapping and the license text are in
  [.claude/THIRD_PARTY_NOTICES.md](.claude/THIRD_PARTY_NOTICES.md).
- **John Ousterhout**, *A Philosophy of Software Design* – "Design It Twice" and the depth, seam and deletion-test
  vocabulary.
- **Eric Evans**, *Domain-Driven Design* – ubiquitous language, bounded contexts, aggregates.
- **Martin Fowler** – the smell baseline the review agents work from.

## License

MIT
