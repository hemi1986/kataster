# Plan: Feature spec and feature check

Status: decided with the user on 2026-12-15, not built · base `main` @ `c8f9264`

**Problem.** Stories of one feature are built in isolation. The context pack shows a builder its direct dependencies and
nothing else of the feature, so interactions between stories surface in review. In the field report
(`docs/specs/blog-feedback-ideas.md`) one story took four review rounds because its open case belonged to a later story,
and another failed on a criterion that only a later story could meet.

**Solution.** One short file per feature says what exists nowhere else: the goal, the limit and the interactions between
stories. One closing story per feature holds the criteria of the whole feature as scenarios. Scripts check both.

How to read this plan: sections 1 to 4 fix the design, section 5 is the work. Every decision is made. Where the code
differs from a line number or a name here, the code holds; say so in the pull request.

---

## 1. Decisions

| # | Decision |
|---|---|
| **D1** | The spec serves the builder and the reviewers first. It is short prose, so a person can read it too |
| **D2** | A rule that holds after the feature is done lives in `docs/domain/events.yaml`. The spec names its ID and the stories it concerns, never the rule itself in place of the model |
| **D3** | `docs/features/<slug>.md` has three sections: `Goal`, `Out of scope`, `Interactions`. No story list, no status, no Gherkin: those come from the stories |
| **D4** | Every interaction names its stories and either a rule ID or the word `temporary` |
| **D5** | The stories of an interaction are ordered through `depends_on`. **The last one builds and tests the interaction** |
| **D6** | The criteria of the whole feature are the scenarios of one closing story, `type: feature-check`. It depends on every other story of the feature; code derives that, nobody maintains it |
| **D7** | No status and no approval of its own. The user sees the spec when approving the stories. It is final when the closing story is `done`; a later change is a new feature |
| **D8** | Where the file exists, its rules are errors. Where it is missing, there is a warning at most: an upgrade turns no backlog red |
| **D9** | `/feature` writes the spec when it derives two or more stories. Single stories, bugs and chores have none |
| **D10** | A builder never edits the spec. What it finds is reported, handed to later stories of the same run and listed for the user (T09b of the orchestrator plan; T09d: what a reviewer finds too). Since the protected changes of a run the builder of `kataster run` may write a change the story asks for in a commit of its own: the orchestrator takes it off the branch and keeps it as a patch for the user |
| **D11** | The spec is local. The backlog sync does not touch it |

Not part of this plan: the old `/marathon` (it works with the new type without a change, because that type always takes the
full lane), proposals for features that have no spec, and a check that the criteria are the right ones – that stays with the
user and the acceptance tester.

---

## 2. The feature file

`docs/features/<slug>.md`, `<slug>` as in the stories' `feature:`.

```markdown
---
feature: order-refunds
title: Refund an order
---

## Goal

A clerk can refund a paid order in full or in part. The customer sees the refund in the order history.

## Out of scope

- Refunds to another payment method than the one used

## Interactions

- ST-041, ST-044 · HS-12 – A partial refund leaves the order open; only a full refund closes it.
- ST-042, ST-043 · temporary – Until ST-043 is done, a refund is recorded but the customer is not told.
- ST-017, ST-044 · POL-RestockOnRefund – A refund of a shipped order must not restock it twice.
```

Grammar:

- Frontmatter: exactly `feature` (equals the file name without `.md`, kebab-case) and `title` (not empty).
- The three `##` headings above, in this order, in English whatever the artifact language. No other `##` heading.
- `Goal` is not empty. `Out of scope` and `Interactions` hold the line `- none` when there is nothing to say.
- An interaction is a list item `- <stories> · <rule> – <text>`:
  - `<stories>`: two or more different `ST-NNN`, separated by a comma;
  - `<rule>`: one ID of `events.yaml` with the prefix `AGG`, `CMD`, `EVT`, `POL`, `RM` or `HS`, or `temporary`;
  - ` – ` may also be written ` - `;
  - an indented line continues the text.
- At most 800 words in the whole file (`MAX_FEATURE_WORDS`).
- `README.md` and files that start with `_` are not specs.

---

## 3. Rules

`<slug>` is the feature of the spec. "Open" means neither `done` nor `superseded`. "Outside" means a story of another
feature or of none.

### 3.1 Always errors

| # | Rule |
|---|---|
| E1 | The grammar of section 2 |
| E2 | A line outside the frontmatter that starts with `Scenario:`, `Scenario Outline:`, `Example:`, `Given `, `When ` or `Then ` (after optional spaces or a list mark): "scenarios belong to a story". |
| E3 | A named story does not exist, or is `superseded` (the message says: name its replacement) |
| E4 | An interaction names no story of `<slug>` |
| E5 | An outside story in an interaction is not `done` |
| E6 | An interaction names a `feature-check` story |
| E7 | The rule ID does not exist in `events.yaml` (skipped when the model cannot be read) |
| E8 | More than one `feature-check` story of `<slug>` that is not `superseded` |
| E9 | The closing story is `in-progress` or `done` and another story of `<slug>` is open: "the feature is closed – this story belongs to a new feature". Reported on the late story |

### 3.2 Errors before a story leaves `review` ("pending")

While every story of `<slug>` is `draft` or `review`, these are warnings. As soon as one is `ready-for-human-review`,
`ready`, `in-progress` or `done`, they are errors. The change to `ready-for-human-review` and to `ready` is always refused
while one of them is open.

| # | Rule |
|---|---|
| P1 | `<slug>` has no `feature-check` story that is not `superseded` |
| P2 | The stories of an interaction are not ordered (3.3) |
| P3 | The building story (3.3) does not contain the rule ID anywhere in its file. Not for `temporary`, not when the building story is `done` |
| P4 | The rule is a hotspot that is not `resolved`: "settle HS-n first" |

### 3.3 Order and building story

`deps(x)` are the dependencies of story `x` (`dependenciesOf`, task F1). `x` **reaches** `y` when `y` is in the transitive
closure of `deps(x)`.

1. Outside stories are `done` (E5) and come first; among themselves their order does not matter.
2. Of the remaining stories every pair must be ordered: one reaches the other. A pair that is not gives P2: "ST-041 and
   ST-044 interact (HS-12): one must depend on the other".
3. The **building story** is the one that reaches all the others of step 2; with a single one, it is that one.

### 3.4 A closed feature

When the closing story is `done`, only E9 is checked. The file is a record: an ID that later leaves the model must not turn
`verify` red.

### 3.5 Without a spec

- A `feature-check` story without a readable `docs/features/<slug>.md` is an error on the story.
- Two or more stories of a feature in `draft`, `review` or `ready-for-human-review`, and no file: one warning per feature,
  only in a run over all stories. Nothing else.

---

## 4. The closing story

```markdown
---
id: ST-045
title: The refund feature works as a whole
type: feature-check
feature: order-refunds
priority: must
risk: medium
depends_on: []
labels: [feature:order-refunds]
status: review
---

## Task
Check what only the finished feature can show.

## Acceptance Criteria

Scenario: A partly refunded order can be refunded in full later
  Given …
  When …
  Then …

## Out of Scope
- none

## Open Questions
- none
```

- 1 to 4 scenarios, each with Given, When and Then. No checklist: a `- [ ]` item is an error, because a checklist accepts a
  note as evidence and a scenario needs a test.
- `feature` is required. `aggregate`, `command` and `events` are errors. `context` is optional.
- `depends_on` may stay empty. Code adds every other story of the feature that is not `superseded`.
- Always the full lane, whatever `risk` says (`storyLane` already does this for a type it does not know).
- Scenario ↔ test as for `domain`: a test titled `ST-045: <scenario>`. **A skipped test does not count.**
- When a scenario is red, the story fixes the code as long as the documented rules say what is right. If they do not, the
  story is `blocked` like any other.

What code cannot decide: whether these are the right criteria (the user, at `ready`) and whether the test really shows the
scenario (the acceptance tester).

---

## 5. Tasks

**For every task.** One branch and one pull request, in English. Before the commit: `npm test`,
`npm run typecheck --prefix .claude`, `npm pack --dry-run`. An entry under `## Unreleased` in `CHANGELOG.md`. Tests use
`node --test` and install into temp directories like `test/story-lint.test.mjs`; no test calls a model. The payload stays
project-neutral. Node ≥ 22.18, erasable TypeScript only, no new dependency.

| Task | Content | Depends on |
|---|---|---|
| F1 | The type `feature-check` | – |
| F2 | The spec: parser, rules, gate | F1 |
| F3 | Context pack and `q feature` | F2 |
| F4 | Candidates, skills and docs | F3 |

F1 to F4 can run beside the orchestrator tasks. Shared files: F1 and F2 touch `orchestrator/gates.ts` (as does T08b), and F1
and F2 touch `lib/discovery.ts` and the story schema (as does T15). Rebase before the merge. No release between F1 and F4.
The orchestrator part is **T09b** in `docs/plans/deterministic-orchestrator.md`; it needs F3, and nothing there waits for it.

### F1 – The type `feature-check`

**Goal:** A closing story can be written, linted, built and finished; its dependencies are derived.
**Files:** `.claude/lib/{discovery,engineering,metrics-report}.ts`, `.claude/orchestrator/gates.ts`,
`.claude/skills/user-stories/schema/story.schema.json`, `.claude/skills/implement/scripts/{check-scenarios,story-context}.ts`,
`.claude/skills/groom-backlog/scripts/backlog-health.ts`; new `test/feature-check.test.mjs`.

**Steps:**
1. Schema: add `feature-check` to `type`. `discovery.ts`: `export const FEATURE_CHECK = "feature-check"`; add it to the
   comment on the story types and to the "unknown type" check and its message.
2. `export const hasScenarios = (meta: Obj): boolean => isDomain(meta) || meta.type === FEATURE_CHECK;` – "its scenarios need
   tests", as opposed to `isDomain` = "a story on the domain model". Replace `isDomain` by `hasScenarios` **only** here:
   - `engineering.ts` `buildErrors`
   - `check-scenarios.ts`, the loop over the stories
   - `metrics-report.ts` `storyInfos` (weight)
   - `story-context.ts`, the block *Test titles (exact)*

   Everything else keeps `isDomain`. In `gates.ts` add `"feature-check"` to `SCENARIO_TYPES`; that file imports neither
   `discovery.ts` nor `engineering.ts`.
3. `checkBody` and `validateStories` for `feature-check`, as in section 4: `## Task` present; at least 1 scenario; each with
   Given, When, Then; no checklist item; more than `MAX_SCENARIOS` is a warning in `draft` and an error in `review` and
   `ready-for-human-review`; `feature` set; `aggregate`, `command`, `events` (not empty) are errors.
4. `discovery.ts`: `export function dependenciesOf(story: Story, stories: Map<string, Story>): string[]`. For any other type
   the story's `depends_on`. For `feature-check` the union, without duplicates and without itself, of `depends_on` and the IDs
   of every story with the same `featureOf` whose status is not `superseded`, in ID order. A second `feature-check` of the
   same feature is left out.
5. Use it instead of `meta.depends_on` in: `engineering.ts` `transitionErrors` and `openDeps`; `discovery.ts` the cycle check
   and `backlogOrder`; `backlog-health.ts` all three places; `story-context.ts` *Dependencies*. `backlogOrder(group)` gets an
   optional second parameter, the map of all stories; its default is the group itself.
   **Not** in `backlog.ts` and `backlog-jira.ts`: the tracker gets what the file says, otherwise a pull would write derived
   IDs into the story.
6. The table in `BACKLOG.md`: for a `feature-check` story the column *Depends on* shows `` all of `<slug>` `` and after it the
   explicit `depends_on` that belong to another feature, if any.
7. `testTitles()` returns `skipped: boolean` as well. A title is skipped when the text right before its opening quote matches
   `/(?:\.(?:skip|todo|fixme)|\bx(?:it|test|describe))\s*\(\s*$/`. `scenarioCoverage` ignores skipped titles **only** for
   `feature-check`; `domain` stays as it is. `check-scenarios.ts` adds "(only a skipped test)" to the message when that is the
   reason. Known limit, in the comment: a skipped surrounding `describe` is not seen.

**Acceptance criteria:**
- A valid closing story lints green. Each violation of section 4 gives its own message.
- A closing story cannot go to `in-progress` while another story of its feature is open; the message names them. A
  `superseded` one does not block it. A story added to the feature later blocks it without an edit to the closing story.
- A story of the feature that depends on the closing story is reported as a cycle.
- `done` is refused while a scenario has no test or only a skipped one.
- `storyLane` gives `full` for every `risk`. `planBatch` never puts a closing story into a batch.
- In gate `criteria` a closing story with an untested scenario is red.
- `kataster`-installed projects without such a story: every existing test passes unchanged.

**Tests:** one case per line above; `testTitles` for `it.skip`, `test.todo`, `xit`, `test.fixme` and a normal test;
`dependenciesOf` with a legacy `feature:<slug>` label; a backlog push payload that holds only the written `depends_on`.

### F2 – The spec: parser, rules, gate

**Goal:** The file is checked by the linter, the hook and `verify`, and no story leaves `review` while it is not settled.
**Files:** new `.claude/lib/feature-spec.ts`, `templates/docs/features/README.md`,
`.claude/skills/user-stories/templates/feature-template.md`, `test/feature-spec.test.mjs`; changed
`.claude/lib/{discovery,engineering}.ts`, `.claude/hooks/validate-docs.ts`,
`.claude/skills/user-stories/scripts/lint-story.ts`, `.claude/orchestrator/gates.ts`,
`.opencode/agents/story-builder.md`, `test/install.test.mjs`.

**Steps:**
1. `lib/feature-spec.ts` is pure: no file access, no import of `discovery.ts` or `engineering.ts`.

   ```ts
   export const MAX_FEATURE_WORDS = 800;
   /** rule null = `temporary`. */
   export interface Interaction { stories: string[]; rule: string | null; text: string; line: number }
   export interface FeatureSpec { slug: string; title: string; goal: string; outOfScope: string; interactions: Interaction[] }
   /** `slug` is the file name without `.md`. The spec is null when an error leaves nothing to check. */
   export function parseFeature(slug: string, text: string): { spec: FeatureSpec | null; errors: string[] };

   export interface FeatureStory {
     id: string; feature: string | null; type: string; status: string;
     /** From `dependenciesOf`. */
     deps: string[];
     /** The whole file, for P3. */
     text: string;
   }
   /** Rule IDs of the model; `open` is true for a hotspot that is not resolved. */
   export type Rules = Map<string, { open: boolean }>;
   /** `story`: the story a finding belongs to (E9); without it, it belongs to the spec. */
   export interface Finding { message: string; story?: string }
   export interface FeatureCheck { errors: Finding[]; pending: Finding[]; closed: boolean }
   export function checkFeature(spec: FeatureSpec, stories: Map<string, FeatureStory>, rules: Rules | null): FeatureCheck;

   /** 3.3: the building story, or the pairs without an order. */
   export function buildingStory(i: Interaction, slug: string, stories: Map<string, FeatureStory>):
     { ok: true; id: string } | { ok: false; unordered: [string, string][] };
   ```

   A pair that fails E3 or E5 is left out of P2 and P3, so one mistake gives one message.
2. `discovery.ts`: `FEATURES_DIR`, `featureFiles()` and `featureCheck(slug, stories, model)`, which reads, parses and checks
   one file and returns `null` when there is none. `validateStories` calls it after the loop over the stories:
   - `only` is null: every file, plus the two rules of 3.5;
   - `only` is a file in `docs/features/`: that file alone;
   - `only` is a story: only E9 for this story, and the first rule of 3.5.

   Pending findings become errors or warnings as in 3.2. `isMine` already compares paths.
3. `engineering.ts` `transitionErrors`: for `to` `ready-for-human-review` or `ready`, append every error and every pending
   finding of the story's feature, each with the prefix `feature <slug>: `. No file: nothing.
4. `validate-docs.ts`: a branch for `docs/features/*.md` (not `README.md`, not `_…`) that runs `validateStories(report, path)`.
   In addition, when the closing story was `done` at `HEAD` (`headStatus`) and the content differs from `HEAD`
   (`headContent`): "the feature is closed – its spec is final; capture the change as a new feature". The OpenCode
   plugin runs the hook for every written file without a path filter, so nothing changes there.
5. `lint-story.ts` accepts `docs/features/<slug>.md` as its target; usage text and comment say so. The closing line
   "Spec linter OK" names the file.
6. `gates.ts`: `docs/features/` joins `PROTECTED_PREFIXES`. `.opencode/agents/story-builder.md`: an `edit` rule
   `docs/features/*` with `deny`, like the one for `docs/adr/*`. The Claude agent file has no path rules; the gate covers it.
7. `feature-template.md` is the example of section 2 with placeholders. `templates/docs/features/README.md`: at most 25
   lines – what the file is for, the grammar, "written by `/feature`, final when the closing story is done". The installer
   seeds it through `copyDocsSkeleton`; add it to the file list in `install.test.mjs`.

**Acceptance criteria:**
- Every rule of 3.1 and 3.2 has one failing and one passing case.
- With an open P1 to P4, `story-status.ts ST-NNN ready-for-human-review` and `--feature <slug> ready` are refused and name
  the reason; after the fix both pass.
- Pending findings are warnings while all stories are in `draft` or `review`, and errors (exit 1 of `validate-stories.ts`)
  once one story is further.
- A closed feature stays green when a rule ID is removed from `events.yaml`. An edit to its file makes
  the hook exit 2 with the reason.
- A project with features and no `docs/features/` gets at most warnings. A fresh install and an `upgrade` from the last
  release are green.

**Tests:** `parseFeature` and `checkFeature` as tables without files; the rest through the installed scripts and the hook in
a temp repository.

### F3 – Context pack and `q feature`

**Goal:** A builder and a reviewer see the feature around a story, and nothing they do not need.
**Files:** `.claude/skills/implement/scripts/story-context.ts`, `.claude/lib/{pack,query}.ts`,
`.claude/skills/domain-model/scripts/q.ts`, `test/context-pack.test.mjs`, `test/query.test.mjs`.

**Steps:**
1. `pack.ts`: `featureSection(input): string[]`, pure. `story-context.ts` prints it right after *Dependencies*, for every story
   with a feature that has at least one other story. Form, here for ST-041 of section 2:

   ```markdown
   ## Feature `order-refunds` (`docs/features/order-refunds.md`)

   <text of Goal>

   **Out of scope of the feature:** <text of Out of scope>

   ### Stories of the feature

   - ST-041 – Refund an order in part – **this story**
   - ST-042 – Record a refund – **ready**
   - …

   ### Interactions of this story

   - **Not here – ST-044 builds it.** With ST-044 · HS-12 – A partial refund leaves the order open; …

   An interaction another story builds is not missing here: do not build it, and do not report it as a finding. A merge
   blocker is reported in any case.
   ```

   - Line for the building story: `- **This story builds and tests it.** With ST-041 · HS-12 – …`.
   - `temporary`: `**Temporary until ST-043 – leave it.**` and `**This story ends this state.**`.
   - The building story comes from `buildingStory`. Without an order: `**Order not settled.**`.
   - A story without an interaction: no *Interactions* heading and no closing paragraph.
   - Stories in ID order, `superseded` ones left out.
   - No spec file: the heading without the path, and only *Stories of the feature*.
   - A file that cannot be parsed: the line `docs/features/<slug>.md cannot be read – run the spec linter` in place of the
     texts. The pack never fails because of it.
2. A `feature-check` story gets **all** interactions, each as `- ST-041, ST-044 · HS-12 – …`, and in place of the closing
   paragraph: "This story checks the finished feature. Write the scenarios as tests against what is there. Where one is red,
   fix the code as far as the documented rules say what is right; where they do not, the story is blocked."
   *Dependencies* shows only dependencies outside the feature, because the list of stories already has the others.
3. The rule IDs of the interactions shown are added to the IDs the pack picks from the model, as if the story named them. An
   interaction that another story builds does **not** add its ID for this story: one line is enough there.
4. `q feature <slug>`: goal, out of scope, interactions with their building story, all stories with status (`done` and
   `superseded` included), the closing story, and whether the feature is closed. `--json` gives the same as data. `QueryData`
   gets `features: { slug: string; spec: FeatureSpec | null; errors: string[] }[]`, read by the script. A feature that only
   stories name is answered without the texts. An unknown slug is exit 2 with the three nearest.
   `feature-pack --feature <slug>` puts the same answer in place of its *Stories of feature* section.

**Acceptance criteria:**
- The pack of an earlier story says which story builds the interaction; the pack of the building story says that it does.
- A story without a feature has the same pack as before, byte for byte.
- A pack never contains an interaction that does not name the story, except for the closing story.
- `q` stays read-only (`query.test.mjs`).

**Tests:** one fixture feature with the three interactions of section 2 and a pack per role: earlier story, building story,
`temporary` both ways, closing story, no spec, broken spec.

### F4 – Candidates, skills and docs

**Goal:** `/feature` finds interactions, writes the spec and the closing story, and the user sees both before approving.
**Files:** new `.claude/skills/user-stories/scripts/interactions.ts`, `test/interactions.test.mjs`; changed
`feature/SKILL.md`, `user-stories/SKILL.md`, `review-stories/SKILL.md`, `implement/SKILL.md`, `templates/docs/workflow.md`,
`templates/docs/stories/README.md`, `README.md`, `guide/`, `AGENTS.md`, `src/cli.mjs` (help text of `lint-story`).

**Steps:**
1. `interactions.ts <slug> [--json]`: read-only, proposes pairs. For each open story `S` of the feature except the closing one,
   with `T` = another such story with a higher ID, or a `done` story outside the feature:
   - **policy**: a policy has an event of `S` in `when` and the command of `T` in `then`, or the other way round;
   - **read model**: both stories have an event in `fed_by` of the same read model;
   - **aggregate**: both name the same aggregate.

   One line per pair with every reason, for example `ST-041 + ST-044 – policy POL-RestockOnRefund; aggregate AGG-Order`. Pairs
   already in the spec are marked `(noted)`. Pairs inside the feature come first. Of the outside stories at most 10 per `S`:
   policy before read model before aggregate, then the higher ID; what is left out is counted ("12 more share AGG-Order").
   Last line: "Candidates from the model only – an interaction the model does not know is not listed." Exit 0, also without a
   pair; exit 2 for an unknown slug. The directory is already in `ALLOW`, so the script must never write.
2. `feature/SKILL.md`, section 5, after the stories are written and only with two or more stories:
   1. Run `interactions.ts <slug>`. Go through the list; add what the grilling showed and the list does not have. Ask the user
      only where the model and the grilling do not answer, in **one** round with recommendations.
   2. A lasting rule goes into `events.yaml` first (invariant, policy, or a resolved hotspot). Only its ID goes into the spec.
   3. Write `docs/features/<slug>.md` from the template. Set `depends_on` so that every interaction has an order, and give the
      building story a scenario for it and its rule ID in `## Context`.
   4. Write the closing story: what can only be seen when everything is there. Ask the user for these criteria; they are
      product decisions.
   5. `lint-story.ts docs/features/<slug>.md` until green.

   Step 7 (wrap-up) names the spec, the interactions and the closing story.
3. `review-stories/SKILL.md`: when all selected stories share a feature, lint its spec in step 2 and show goal, limit,
   interactions and the scenarios of the closing story above the approval table in step 7.
4. `user-stories/SKILL.md`: the type in the table of types and in the lane table; a section *Feature spec and closing story* of
   at most 25 lines; *Status Workflow*: what a closing story needs. It names the template; it does not repeat the grammar.
5. `implement/SKILL.md`: `feature-check` in the row of `domain` (TDD per scenario). One line; the limit in
   `skill-size.test.mjs` stays.
6. `templates/docs/workflow.md`: `docs/features/` in the sources of truth, the headings `## Goal`, `## Out of scope`,
   `## Interactions` in the list of what stays English, one rule "The feature spec holds only what exists nowhere else".
   `templates/docs/stories/README.md`: one bullet. `README.md`: the type in the lane table and a short section. `guide/`: one
   paragraph where `/feature` is described. `AGENTS.md`: one bullet *Feature spec* with D2, D5, D6, D8 and the names of the
   functions that decide (`dependenciesOf`, `checkFeature`, `buildingStory`, `hasScenarios`).

**Acceptance criteria:**
- `interactions.ts` finds each of the three reasons, in both directions for the policy, and skips `superseded` stories.
- With 30 `done` stories on one aggregate the output names 10 and counts the rest.
- `install.test.mjs`, `skill-size.test.mjs` and `base-load.test.mjs` pass with their present limits.
- No skill text repeats the grammar of section 2.

**By hand:** one `/feature` run with three or more stories in a throwaway project. In the pull request: the spec, the
interactions found by the script and by the grilling, and the pack of one earlier and one building story.

---

## 6. Risks

| Risk | Answer |
|---|---|
| The spec becomes one more pile of paper | Three sections, 800 words, no copy of anything. Single stories have none |
| The order of D5 makes chains longer and parallel runs rarer | Only stories that really interact are ordered, and those must not run at the same time anyway |
| Interactions are still missed | The script finds candidates, not all of them. T09b hands on what a builder discovers; the closing story tests the whole |
| Reviewers stay silent about a real bug because the pack says "not here" | The sentence names one interaction only, and a merge blocker is reported in any case |
| A closing story waits forever for a dropped story | `superseded` frees it; the refusal names the stories it waits for |
