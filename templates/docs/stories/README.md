# Stories

One Markdown file per story: `ST-NNN-short-title.md`. `BACKLOG.md` (open stories) and `DONE.md` (done and superseded) are generated – never edit them by hand.
`done/` is optional and holds finished stories: `node .claude/skills/user-stories/scripts/archive-stories.ts --write` moves them there. Never create or move a story by hand in it.
Rules, format and splitting: `.claude/skills/user-stories/SKILL.md`.
Template: `.claude/skills/user-stories/templates/story-template.md`.

Workflow: `draft → review → ready-for-human-review → ready → in-progress → done` (plus `superseded`).

- The **spec linter** is the gate: `node .claude/skills/user-stories/scripts/lint-story.ts <file>` (or
  `kataster lint-story`). It checks frontmatter, `aggregate`/`command`/events against `docs/domain/events.yaml`,
  Gherkin `Given/When/Then` and the scenario limit – deterministically, no LLM.
- Green → `ready-for-human-review`; **the user approves `ready`**. `/implement` only picks up `ready`.
- **1-command rule:** one `type: domain` story = one command + its events on one aggregate, at most 4 scenarios.
- An aggregate with `status: unresolved` blocks the story at `ready-for-human-review`; settle the boundary and
  its hotspot in grilling first. A missing status means `target`; `as-is` is allowed.
- **Chores and tasks:** `type: chore` or `type: task` for UI tweaks, refactorings, dependencies and setup – no
  Gherkin matching. `type: tech-task` keeps its checklist; `type: spike` is a timeboxed question.
- **`risk` decides the review lane** (`low`, `medium`, `high`; missing = `medium`): a chore or task with `risk: low`
  is built without review, a domain story with `risk: low` gets the code reviewer alone. `high` also needs a
  research source.
- `ui: true` marks a story with a frontend part; it triggers the on-demand UX utility, never a gate.
- A story that turns out wrong goes back to `review` with an `[OPEN]` and a row in `OPEN_QUESTIONS.md`.
- `done` is final: a change to finished behaviour is a new story.
- `feature: <slug>` links a story to the `/feature` run that derived it.
- **A feature of two or more stories** has `docs/features/<slug>.md` (interactions between stories, see `docs/features/README.md`)
  and one closing story, `type: feature-check`, with the scenarios of the whole feature; it is always built in the full lane
  and waits for every other story of its feature.

## Metrics

`metrics/` holds one append-only file per story (`ST-NNN.json`) and per feature (`feature-<slug>.json`): tokens,
model, harness and time of every marked phase, written by `story-metrics.ts mark … end` and the session hooks –
never by hand. Commit them with the work, unless `artifacts.commitMetrics` in `.claude/project.json` is `false`
(then git ignores the directory). `node .claude/skills/metrics/scripts/story-metrics.ts report` shows cost
(from `metrics.prices` in `.claude/project.json`), the features' spec cost shared across their stories, and size
vs. actual. Details: `.claude/skills/metrics/SKILL.md`.

## Backlog backend

`docs/stories/` is the backlog when `.claude/project.json` has `backlog.provider: "local"` (the default). With
`"github"` or `"jira"`, the tracker is the source of truth and this directory is its **local mirror**:

- a story keeps its stable `ST-NNN` id and carries `external: { provider, key, url }`
- pull before reviewing or implementing, push after creating, changing or approving a story
- a story must be linked before it reaches `ready`
- the tracker wins on conflict; the local copy is backed up, never silently lost
- reviews and `OPEN_QUESTIONS.md` stay local; `BACKLOG.md` and `DONE.md` are generated from the mirror

Sync with `/backlog`; the rules are in `.claude/skills/backlog/SKILL.md`.

Start with `/bootstrap` (greenfield) or `/adopt` (brownfield), then `/feature` for new work.
