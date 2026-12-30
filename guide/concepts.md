# Concepts

The vocabulary the workflow uses, and why each piece exists.

## Grilling

An interview in **rounds**. The **frontier** is every decision whose prerequisites are settled – the questions that
can be asked now without guessing at answers you haven't heard. Each question is numbered and carries a recommended
answer, worded so that "yes" accepts it. Answers reshape the tree and push the frontier outward.

Two rules make it work:

- **Facts are the agent's job, decisions are the user's.** Files, code, docs, history – look it up. Never ask the
  user something you could find yourself.
- **Do not act until the frontier is empty** and the user confirms a shared understanding.

When a frontier question rests on an **external fact** – a standard, a library capability, a regulatory requirement,
a security or privacy rule – the agent researches it before the round. The `researcher` is read-only and returns
findings with source, tier, retrieval date and confidence; the main session writes them to
`docs/research/<topic>.md` with an expiry. The finding is evidence, not a decision: the recommendation cites it
(`➡️ … (RFC 9700 §2.1.1; F1 in docs/research/oauth-pkce.md)`), and only a confirmed finding becomes a testable
criterion. A trigger is not a mandate – if the model, an ADR or a valid research file already answers it, nothing
runs.

`/grill-me` is the pure form. `/grill-with-docs` adds the glossary and ADRs. Every discovery command embeds it.

## The artifacts

| Artifact | What it is | Who owns it |
|---|---|---|
| `CONTEXT.md` | Glossary – the ubiquitous language. One canonical word per concept, alternatives under `_Avoid_` | user, maintained by the agent |
| `docs/domain/events.yaml` | Event storming model: actors, contexts, aggregates, events, commands, policies, read models, hotspots, flows | user, written by the agent |
| `docs/domain/context-map.md` | **Target** bounded contexts and their relationships (DDD patterns) | domain-architect, `/bootstrap`, `/shape`, `/feature`, `/improve-codebase-architecture` |
| `docs/domain/context-map.as-is.md` | **As-is** snapshot recovered from code, with evidence | `/adopt` only |
| `docs/domain/gap-register.md` | Generated rows for every `as-is`/`unresolved` aggregate, linking as-is and target; decisions outside the block | `/adopt`, user |
| `docs/architecture/data-model.md` | Logical, stack-neutral model per aggregate; lifecycle and ER diagrams | domain-architect |
| `docs/engineering/conventions.md` | How code is built here, including the seam catalog | user |
| `docs/adr/` | Architecture decisions. `proposed` until the user accepts; an ADR says what holds today and is edited when the user changes the decision | user |
| `docs/stories/` | The backlog. One Markdown file per story; `BACKLOG.md` (open stories) and `DONE.md` are generated; finished stories may lie in `done/`. With a tracker, this is the local mirror | main session as spec engineer; spec linter; `/backlog` with a tracker |
| `docs/product/vision.md` | Problem, user groups, goals, non-goals, success criteria | user |
| `docs/product/ux-guidelines.md` | The interface yardstick, as numbered rules with date and reason | ux-designer, approved by user |
| `docs/research/<topic>.md` | Evidence for a cross-cutting question: findings with source, tier, confidence and an expiry. Evidence, not a specification | researcher (read-only); main session writes; user confirms findings |
| `docs/prototypes/<slug>/` | Throwaway prototypes on their own branch; only the README stays on the default branch | ux-designer; verdict in the story and the guidelines |

## Events, commands, aggregates

- An **event** is a business fact in the past tense: "Order placed". Not a button click, not "Record saved".
- A **command** is an intent that produces events: "Place order". It has an actor (or a policy) and rules.
- A **policy** is "whenever <event>, then <command>" – including time-triggered ones.
- A **read model** is what an actor needs to decide to send a command.
- An **aggregate** protects the invariants that must be consistent *immediately*. Everything else is eventually
  consistent via events and policies.
- An **invariant** is stated once, on the aggregate. A command's rules list only what it adds beyond them.

IDs are prefixed and stable: `ACT-`, `EXT-`, `BC-`, `AGG-`, `EVT-`, `CMD-`, `POL-`, `RM-`, `HS-`, `FLOW-`, `ST-`.
The code carries the same IDs, which is what makes traceability checkable.

## Stories

A story is a vertical slice of observable behaviour: `draft → review → ready-for-human-review → ready →
in-progress → done` (plus `superseded`).

- **The linter is the gate.** `lint-story.ts` checks the spec deterministically. Green → `ready-for-human-review`;
  the user approves `ready`.
- **Discovery ends at `ready`.** Engineering moves `ready → in-progress → done`.
- **1-command rule.** One domain story = one command + its events on one aggregate, at most 4 scenarios. A second
  command is a second story.
- **Chores and tasks.** `type: chore`/`task` for UI tweaks, refactors, dependencies and setup – a checklist, no
  Gherkin matching.
- **`risk` is part of the spec.** `low`, `medium` or `high`, set when the story is written and approved with it. It
  decides the review lane (below); `high` also asks for a research source.
- **A story that turns out wrong goes back to `review`** with an `[OPEN]` and a row in `OPEN_QUESTIONS.md` – never
  guessed into shape during implementation.
- **`done` is final.** A change to finished behaviour is a new story.
- **A scenario title becomes a test title**: `ST-NNN: <scenario title>`. `verify.ts` checks the link for domain
  stories.

### Stories from tickets

`/feature` can start from an `ST-NNN`, a GitHub issue (`#123` or URL), a Jira key or a pasted ticket. The ticket is
**evidence, not a specification**: its acceptance criteria are grilled like any other claim, contradictions with the
model are findings, and the source is recorded in the story (`Source: …`). A bug gets one regression story with the
label `bug`; if the documented rule itself is wrong, it is a feature, because the rule changes. The intake is
read-only – it never writes stories, `external` links or sync state.

### Feature spec and closing story

A feature of two or more stories gets a short spec, `docs/features/<slug>.md`: the goal, the limit and the interactions
between its stories – what each pair must agree on, with the rule ID in `events.yaml` that says it. `/feature` proposes
the candidates from the model (`interactions.ts`), asks you only what the model and the grilling leave open, and writes one
closing story (`type: feature-check`) with the criteria of the whole feature – those are your decision. You see the spec and
the closing story's scenarios above the approval table in `/review-stories`. The builder of a story sees only the part of the
spec that concerns it, and never edits it.

## Asking instead of reading

The discovery files grow with the project: in a mature one `events.yaml` alone is more than 50,000 words. A skill that only
wants to know what exists for an idea does not read them; it asks `q` (`kataster q --help`): one element, one aggregate with
its commands, events and open hotspots, one context, the ADR list, the conventions of one section, or – for `/feature` and
`/shape` – a **feature pack** that gathers the matches, the best three contexts, their gaps and stories, the ADR list and the
glossary terms in one answer. A linked element is only `ID – Name`; what is left out says so and names the call that gives it.
The files remain the only source – nothing is indexed – and a file that is about to be edited is still read whole.

## Initiatives

An **initiative** is a proposal for an idea larger than one feature: a new service, a new bounded context, a
migration, a cross-context capability. `/shape` writes it to `docs/product/initiatives/<slug>.md` after the user
confirms the summary. It answers four questions: should we, where does it belong, what changes vs. what is new, and
what does it roughly cost. It ends with one recommendation: go, go with slice 1, spike first, needs discovery, park
or no-go.

An initiative is **not** a work item: no `ready`/`done`, no stories, no second backlog. The cost is always a range
with a basis and a confidence – an analogue service is evidence, not a template. Each accepted slice then goes
through `/feature`, which creates the stories and runs the review.

## Prototypes

A **prototype** is throwaway code that answers one design question. It is not a first draft: no tests, no
persistence, no production path. The question decides the branch – `ui` (what should it look like) or `logic`
(does the state model feel right). In discovery it is one self-contained HTML file under
`docs/prototypes/<slug>/`, built by the `ux-designer`; a question that needs the real application page is built
by the main session during `/implement`.

`/feature --prototype` (or a proposal from the UX frontier during grilling) adds the phase between grilling and
the stories. The verdict goes into the story (`Prototype: prototype/<slug> – <question> – <verdict>`) and, when
it is a recurring rule, into `ux-guidelines.md` as a G-number. The code is captured on a throwaway branch
`prototype/<slug>` and never merged. `/implement --prototype` does the same for an open UI question during
engineering; if it changes the story, the story goes back to `review`.

## The seam catalog

A **seam** is where a test attaches. Testing everything everywhere is not affordable, so the project agrees up front
which kind of code is tested at which seam – pure rule, command, read model, page. That catalog lives in
`docs/engineering/conventions.md`. `/implement` only stops for the user when a story needs a seam that is not in it.

## Review lanes

Who reviews is read from the story – its `type` and `risk` – by one function (`lib/lane.ts`). Nobody picks a lane
while building, and a marathon reads it the same way:

- **Fast lane** – `chore` or `task` with `risk: low`: no review. The gate is `verify.ts` and your merge.
- **Light lane** – `chore` or `task` otherwise, and a `domain` story with `risk: low`: the code reviewer alone;
  `check-scenarios.ts` stands in for the acceptance tester.
- **Full lane** – everything else: code reviewer and acceptance tester in parallel, plus a bug-focused or
  security-focused pass when the diff touches shared platform code or input/auth/uploads.

A missing `risk` counts as `medium`. A lane only goes up: a worker that finds its change touching authorization,
input handling, a migration or security headers says so in its report, and the story gets the full lane. A merge
without the reviews of its lane is refused.

**Triage.** A fix pass is for blockers, majors, tagged merge blockers and the minors a reviewer marks `fix now`.
Every other minor is noted for you and the code stays as it is; a question is an open question or a note. A story
has at most two fix passes, and it is escalated only when a re-review marks the same finding `still open` or a
third round would be needed – a finding that is new in the re-review gets the second pass.

## The acceptance verdict

The **acceptance tester decides** whether a story is done, not the user. The user reviews the pull request and
merges. That keeps one checkpoint with the user (merge) instead of two.

## Marathon runs

`/implement` builds one story with you watching the pull request. `/marathon` builds several in a row without you:
the main session becomes an **orchestrator** that only coordinates (for an unattended run `kataster staffellauf` is the
recommended way – see *A program that steers the run* below). It claims the next planned story, hands it to a
**worker** (the `story-worker` agent in the worker mode of `/implement`), reads the worker's report, runs the same
reviews as `/implement`, and merges the story into an **integration branch** `marathon/<date>` where the full gate
runs again. At the end there is one pull request for the whole run.

Review findings are triaged as in `/implement` (*Review lanes*): what must be fixed goes back to the worker, every
other minor is noted in the summary, and only a real product or domain decision is left for you. A run never turns
leftovers into new stories.

A story in the fast or light lane takes the `ready` low-risk stories that depend on it in a chain along – a
**batch** of at most four (`--max-batch`): one worker, one branch, one review, one verify and one merge, with test
titles and commits still per story. A full-lane story is always built alone.

What the orchestrator would have to ask becomes an **escalation**: the story is set aside with its reason – a
`blocked` report, a story sent back to review, a finding that survived its fix pass – and the run goes on with the next one. A
red `verify.ts` on the integration branch is different: the run stops at once, because every later story would
build on a broken base.

The orchestrator can run cheap: start the session with `claude --model sonnet --effort medium`. The agents do not
inherit the session's model and effort – the `story-worker` runs on Sonnet at `high`, the reviewers on their own
(see the README, *Models and effort of the agents*).

The run's state lives in `.claude/state/marathon.json` and has exactly one writer, `marathon-state.ts`. That is
what makes a run resumable: after a closed session or a crash, `/marathon resume` reads the claims, continues a
story whose branch exists and releases one whose branch does not. Limits keep a run bounded – stories per run,
failures in a row, an optional token or cost budget from the story metrics, and a gate after the foundation tasks
so that you can look at the foundation before the domain stories build on it.

## Story metrics

Every workflow step is a marked phase: `story-metrics.ts mark <ST-NNN|feature:<slug>> <phase> start|end`. The
marker is all the agent does – tokens come from where the harness keeps them (Claude Code transcripts, the OpenCode
database), and the hooks add who set the marker, so subagents and parallel workers are told apart. Each pass is
appended to `docs/stories/metrics/<target>.json` (committed, or local with `artifacts.commitMetrics: false`): tokens (input, output incl. reasoning, cache read/write), model,
harness, agent time and the time spent waiting for the user. Anything outside a phase lands in an `unassigned` entry: a worker's stays on its story, the rest is the
session's own pot (`unassigned.json`, never on another story) that the report shows per session.

Spec work happens before story ids exist, so `/shape` and `/feature` mark the feature; the stories point back with
`feature: <slug>`. The report splits the feature's cost by scenarios (or checklist items) and prices tokens with
`metrics.prices` from the project profile, else – for the Claude models – with a built-in list of API list prices.
It shows uncached and cached tokens apart. Nothing derived is stored, so the key and the prices can change later.
Details: `.claude/skills/metrics/SKILL.md`.

The same sources also give one session as a file: `kataster export-run --session <id> --out run.json` writes its
events in order – prompts, the agent's text, tool calls, file changes as diffs, subagents, waits – with times and
tokens, redacted for publication (secrets, environment values, absolute paths, user names). The format is Kataster's
own, versioned and described by a JSON schema; see *Run export* in the README.

## A program that steers the run

`/marathon` lets a model follow a loop of scripts. `kataster staffellauf` (*Staffellauf* is German for relay race: every story
hands the baton to the next) moves that loop into code: a program in your terminal picks the next story, starts a headless session
per step, checks what it returns against a schema, runs the gates and merges. Because the run's state is a file only this program
writes, a run that was cut off goes on with `kataster staffellauf resume`, and a blocked story is tried again with
`kataster staffellauf retry`. It builds one story at a time or, with `--parallel`, several whose `touches` do not overlap, with
OpenCode or Claude Code. The README, *Unattended runs*, is the manual; this is the idea.

**Who decides what.** Code decides the order of the stories, which gates run and in which order, what a review means (the reviewer's
verdict can only make the outcome stricter, never milder) and the merge. The model writes code, tests and findings – nothing else.
It keeps no books: branch, story status, metrics, review files and the merge are the program's. What a model could only guess – a
domain decision the spec leaves open – ends as a question for you, never as code.

**The life of a story** is a state machine. Only `machine.ts` changes a story's phase, and a pair of phase and event it does not know is an
error, so a story cannot be merged without its gates and its reviews:

```mermaid
stateDiagram-v2
    [*] --> planned
    planned --> implementing: started (worktree and branch made)
    planned --> blocked: setup-failed

    implementing --> verifying: builder reports ready
    implementing --> blocked: builder reports blocked or spec-wrong
    implementing --> blocked: invalid output after one retry, or step failed twice

    verifying --> reviewing: gates green, a reviewer is due
    verifying --> merging: gates green, no reviewer due (fast lane)
    verifying --> implementing: gates red, fix round
    verifying --> blocked: gates red, fix-rounds used up

    reviewing --> reviewing: review in, next reviewer due
    reviewing --> merging: nothing left to fix
    reviewing --> implementing: findings, fix round
    reviewing --> blocked: review-block, still-open, fix-rounds, invalid output or step failed

    merging --> done: updated, gates green, merged
    merging --> implementing: conflict or gates red, fix round
    merging --> blocked: fix-rounds used up, or the update failed

    blocked --> implementing: answered or retry, branch exists
    blocked --> planned: answered or retry, no branch (a fresh start)
    blocked --> merging: finding accepted, or a merge conflict taken up again
    done --> [*]
```

A *fix round* is every return to `implementing` from `verifying`, `reviewing` or `merging`; `maxFixRounds` (default 3) bounds them.
A `blocked` story waits for you: a question to answer, a story to rework (`spec`), or a `retry`. The run goes on with the next story.

## Why a local mirror

One Markdown file per story, versioned with the code, validated by a hook, rendered into `BACKLOG.md`. The agent can
read and write it deterministically, and the domain model and the stories can be checked against each other.

That is the whole answer for `backlog.provider: "local"`. Teams that already work in a tracker get the same properties
with `"github"` or `"jira"`: the tracker is the source of truth, `docs/stories/` is a synchronized mirror, and the
mirror is what validation, test traceability and offline work run on. The story keeps its `ST-NNN` id; the tracker key
lives in `external`. Only the backlog core syncs – reviews and open questions stay local. The tracker wins a conflict;
the local file is backed up before it is overwritten.

GitHub syncs through `gh`; Jira through `mcp-atlassian`, because MCP is reachable only from the agent.
