# Plan: Feedback from issues #75 and #76

Status: decided with the user on 2026-12-16, not built · base `main` @ `7585aff`

Small tasks that belong to neither the orchestrator nor the feature spec. When each one is built stands in
[README.md](README.md). One more result of #75, the rehearsal in `--dry-run`, is **T09c** of
`deterministic-orchestrator.md`.

**For every task.** One branch and one pull request, in English. Before the commit: `npm test`,
`npm run typecheck --prefix .claude`, `npm pack --dry-run`. An entry under `## Unreleased` in `CHANGELOG.md`. No test calls a
model. The payload stays project-neutral. Where the code differs from a name here, the code holds; say so in the pull request.

---

## I1 – The heading of the ADR log in the artifact language (#76)

**Problem.** `protect-files.ts` knows the log of editorial changes only as `## Editorial changes`. In a project whose ADRs are
written in another language it is the one English heading.

**Decision.** An optional key `adr.editorialHeading` in `.claude/project.json`. No built-in translation: the payload has no
hardcoded language, and a key works for every one. **The English heading always stays valid**, so a project that sets the
key later keeps its older ADRs.

```json
"adr": { "editorialHeading": "Redaktionelle Änderungen" }
```

**Files:** `.claude/lib/config.ts`, `.claude/hooks/protect-files.ts`, `.claude/skills/architect/ADR-FORMAT.md`,
`.claude/skills/architect/SKILL.md`, `src/cli.mjs` (doctor), `README.md` (profile), `guide/install.md`,
`test/protect-files.test.mjs`, the doctor test.

**Steps:**
1. `config.ts`: `DEFAULT_EDITORIAL_HEADING = "Editorial changes"`.
   - `editorialHeading(profile = loadProfile()): string` – the configured heading, trimmed; the default when the key is missing
     or not valid. Valid is a string that is not empty after trimming, has no line break and does not start with `#`.
   - `invalidEditorialHeading(profile): unknown` – the value as written when it is set and not valid, otherwise `null`
     (like `invalidStoryBranch`).
2. `protect-files.ts`, `editorialEntries`: a section counts when its `##` heading equals the default **or** the configured
   heading, compared trimmed and without case; plain string comparison, never a regular expression built from the value. The
   entries of **all** such sections form one list, in the order of the file. `isEditorialChange` stays as it is. So renaming the
   heading of an existing log is an editorial change like any other: it needs one new dated entry and keeps the old ones.
3. The block message names the configured heading. With a configured heading it adds nothing about the English one.
4. `ADR-FORMAT.md`: one sentence in *Editorial changes* – the heading is `adr.editorialHeading` of `.claude/project.json` when that
   is set. `architect/SKILL.md`: the mention points to `ADR-FORMAT.md` instead of naming the heading. The mention in
   `implement/SKILL.md` stays: that file is at its size limit, and the hook names the right heading.
5. `doctor`: a check *ADR log heading* in the form of *Story branch pattern*; an invalid value is named with "`## Editorial
   changes` applies". `src/cli.mjs` gets a copy of the rule; say so in a comment at both places.
6. The key is not written by `init` and `upgrade`. `README.md`: the key in the profile example as optional, one sentence below
   it. `guide/install.md`: half a sentence where the heading is named.

**Acceptance criteria:**
- Without the key every existing test of the hook passes unchanged.
- With the key: a new entry under the configured heading is allowed; one under the English heading too.
- An ADR with an English log: a second section with the configured heading and a new entry is allowed; the same edit that drops
  an old entry is blocked; renaming the heading together with a new entry is allowed, without one it is blocked.
- A heading with regular expression characters (`Änderungen (redaktionell)`) works. `""`, `"## X"`, `"a\nb"` and `3` count as not
  set, and `doctor` names them.

OpenCode needs no change: its plugin runs the same hook.

---

## I2 – Simulation and property tests, architecture questions (#75, ideas 9 and 13)

**Problem.** In the field report a simulation found the hang that no single test found. The skills name neither simulations nor
property tests, and `/bootstrap` never asks whether the core can be run deterministically at all.

**Decision.** A reference file that is read when it applies, and three questions. No library, no prescription, no new gate.

**Files:** new `.claude/skills/tdd/simulation.md`; changed `.claude/skills/tdd/SKILL.md`, `.claude/skills/architect/SKILL.md`,
`.claude/skills/bootstrap/SKILL.md`, `.claude/skills/user-stories/SKILL.md`, `templates/conventions.md`, `CHANGELOG.md`,
`test/install.test.mjs` where it lists files.

**Steps:**
1. `tdd/simulation.md`, at most 400 words, examples from a neutral domain (orders, bookings). It says:
   - **When:** many commands in many orders on the same state (rounds, queues, schedules, state machines), or a rule of the form
     "whatever happens, X holds". Not for a single calculation or plain CRUD: there an example says more.
   - **Property test:** generated input, and an assertion about an invariant of the aggregate in `events.yaml`. The title names
     the aggregate's ID and the rule (an invariant has no ID of its own). Never a second copy of the calculation.
   - **Simulation:** a seeded random source plays valid commands through the public interface until the process ends or a step
     limit is reached. It checks the invariants after every step and that the process **ends**; reaching the limit is a failure,
     because that is how a hang shows.
   - **Replayable:** seed and clock are injected, a failure prints the seed and the steps, and a fixed list of seeds runs in the
     suite. No unseeded randomness in the gate: it would be a flaky test. A larger search runs outside it.
   - **A found failure** becomes an ordinary example test with a readable title. The seed stays in the list.
   - **Library:** what the project has. A new one is a decision for the user; a loop with a seeded generator is enough to start.
2. `tdd/SKILL.md`: one sentence at the end of *What a good test is* that names the file and when to read it.
3. `architect/SKILL.md`: a section *Ask what keeps it testable and affordable* before *Offer ADRs sparingly*, three questions,
   each with the hint that "not needed here" is a valid answer:
   - Can the domain core run without clock, randomness, network and database, so that a whole process can be replayed in a test?
   - Which boundaries between modules should a tool check, and from when on?
   - How long may the checks of one change take, and what do they cost once the suite is ten times as large?
4. `bootstrap/SKILL.md`, phase 3, *Shape*: one sentence that asks these three questions. An answer that passes the three criteria
   becomes an ADR, every other one a line in `docs/engineering/conventions.md`.
5. `templates/conventions.md`: a row in the seam catalog, `Process over many steps | the commands through their public interface,
   seeded | simulation | –`.
6. `user-stories/SKILL.md`, *Feature spec and closing story* (from F4): one sentence – a scenario of the closing story may be proven by
   a simulation; the test carries the scenario's title like any other.

**Acceptance criteria:** `skill-size.test.mjs`, `base-load.test.mjs` and `install.test.mjs` pass with their present limits · the new
file is installed in both harnesses' setups and named in `tdd/SKILL.md` · no product, library or language is named.

**Depends on:** F4 (step 6 only).

---

## D1 – Decide: a model reads the stories of a run side by side (#75)

**Not a task to build.** A decision for the user, due after F4 and T09c.

**The idea.** Before a run, an agent reads its stories next to each other, across features, and asks everything in one round: a
scenario that can only pass once a later story is built, a dependency nobody stated, two stories that contradict each other.
It moves questions from the middle of the night to the evening before.

**Why not now.** `AGENTS.md` says "No LLM pre-implementation review", and that has held up. The feature spec (F1 to F4) and the
rehearsal (T09c) already catch part of these questions, the first within a feature, the second by code.

**Settled already, should it come:** voluntary · never a gate and no new status · no plan file, the result is a round of questions
and a `kataster run --stories …` line to copy · an answer goes into the story or the model, and a changed `ready` story goes
through `/review-stories` again · the rule in `AGENTS.md` is changed in the same pull request.

**What to decide by:**
1. The answer in #75 to the question how many of the 34 escalations could have been seen by reading the stories beforehand.
2. The questions of real runs since F4.

Build it only when they show cases that neither the feature spec nor T09c would have caught. If there is too little to judge, decide
again after T17, which counts the blocked stories.

**Decided 2026-12-16: not now; again after T17.**
- The answer in #75: of 35 escalations, 10 (6 stories) needed the stories side by side, or against the model and the ADRs. 15 (10 stories)
  were work only a person can do and stood in a single story. 7 were the environment, 2 false alarms, 1 showed only in the code.
- Two of the six stories were order versus criteria; the author expects the feature spec to catch them. What is left is little, and
  he calls the model "a nice-to-have".
- The two real runs with a whole feature since F4 (five stories each) ended without a blocked story.
- The larger group needs no model: **I3** lets a run leave the stories that need a person, and prints the plan as Markdown, for the user
  to read or to give to an agent of their choice. Kataster itself still starts no model for it, and no gate reads the result.

---

## I3 – Stories that need a person, and the run plan as Markdown (#75)

**Problem.** 15 of 35 escalations in #75 were foreseeable: a check on two devices, reading a licence, a deployment by hand. A run starts such
a story, pays for it and blocks, and so does every later run. And the rehearsal shows the order, but not what the stories promise, so nobody
can see in one place that a criterion needs a story that comes later.

**Decision.** A fixed marker, `(human)`, at the start of a checklist item says that only a person can do it. `kataster run` never starts a
story that has one; the rehearsal says so. `--dry-run --markdown` prints the rehearsal as a Markdown document with the criteria of every
story. Nothing guesses from the words of an item: an unmarked one is not found, and the skill says where the marker belongs.

**Not part of it:** `/marathon` (replaced in T18) · a linter rule · a frontmatter field · any change to the gates or the prompts – a story
with the marker never reaches a builder of a run.

**Files:** `.claude/orchestrator/{types,probe,decide,rehearsal,main}.ts`, `.claude/lib/engineering.ts`,
`.claude/skills/user-stories/SKILL.md`, `README.md`, `CHANGELOG.md`, `test/orchestrator-rehearsal.test.mjs`,
`test/orchestrator-rehearsal-real.test.mjs`, `test/orchestrator-run-cli.test.mjs`, and test fixtures that build a `BacklogEntry`.

**Steps:**
1. `engineering.ts`: `humanItems(story): string[]` – the texts of `checklist(story)` that match `/^\(human\)\s+\S/i`, without the marker,
   **ticked or not**. A ticked one counts as well: the rest of the story then needs evidence a builder cannot give. A person finishes
   such a story with `/implement`.
2. `types.ts`: `BacklogEntry` gets `human: string[]`. `RehearsalProbe` gets
   `details: Record<string, { file: string; criteria: string[] }>` for every `ready` story: `file` relative to the repository (`d.rel`),
   `criteria` = `scenarioTitles(story)`, then the texts of **all** items of `checklist(story)`, unchanged – ticked or not, a `(human)` marker
   stays in the text. (A story with the marker is never in *Stories in order*, and a chore or task has no scenarios: without the plain items
   the plan would show no criteria for them.) `probe.ts` fills both.
3. `decide.ts`, `nextEntry`: an entry with a non-empty `human` is never handed out. Nothing else changes: the stories that depend on it
   keep an open dependency and wait.
4. `rehearsal.ts`, `leftOver`, in this order: `does not exist` · `is <status>, not ready` · **new** `needs a person: <first item>`, with
   ` (+<n> more)` when there are more · `waits for …` · `after the stop`. In `waits for …` a `ready` dependency with the marker is
   `ST-005 (needs a person)`; this comes before `(not in --stories)`.
5. `rehearsal.ts`: `renderPlan(r, opts)` next to `renderRehearsal`, same options, returns lines. Pure, no date, so the same checkout gives the
   same text. A line or section without content is left out, except *Stories in order* (`None.`):
   ```markdown
   # Run plan

   Rehearsal of `kataster run`. The order holds only if each story ends done.

   ## Stories in order

   ### 1. ST-001 – Place a booking

   - File: [docs/stories/ST-001-place-a-booking.md](docs/stories/ST-001-place-a-booking.md)
   - Type: domain, lane full
   - Waits for: ST-004
   - Touches: src/bookings/**
   - Open question: HS-12 – Who may cancel a paid booking?
   - Criteria:
     - A free slot is booked

   ## Where the run would end

   max-stories – the run has started 6 stories (limit 6)

   ## Not built by this run

   - ST-007 – needs a person: Read the licence of the map data

   ## What to check by reading

   - Can each criterion hold when its story is built, or does it need a story that comes later?
   - Does a story use something another one builds, without `depends_on`?
   - Do two stories, or a story and an ADR, contradict each other?
   - Is there work only a person can do? Mark its checklist item with `(human)`.
   ```
   The budget line of `renderRehearsal` stands under *Where the run would end*. `Waits for` lists `openDeps`.
6. `main.ts`: the flag `--markdown`. Without `--dry-run` it is wrong use (exit 2). With both, `renderPlan` goes to stdout and nothing else
   does: the two closing lines of `--dry-run` are left out, the warnings of the checks already go to stderr. No file is written;
   `kataster run --dry-run --markdown > plan.md` does it. The usage text and the comment at the top name the flag.
7. `user-stories/SKILL.md`, in the section on `chore` and `task`: work only a person can do (a check on a real device, a contract, a
   deployment by hand, content) is a story of its own with its items marked `- [ ] (human) …`, and the stories that need the result depend on
   it; `kataster run` does not start it. The marker is the same in every language.
8. README: `--markdown` in the list of commands, the marker in the paragraph on `--dry-run`.

**Acceptance criteria:** with a fake adapter that ends every story `done`, the real run builds exactly the stories of `order`, and never one
with the marker · a story that depends on one with the marker is in `left` with `needs a person` · `--dry-run` without `--markdown` prints what
it prints today when no story has a marker · `--dry-run --markdown` writes to stdout only the document and changes no file.

**Tests:** `humanItems`: marker in capitals, in the middle of an item (does not count), ticked, alone without text (does not count) ·
`nextEntry` skips the entry · each text of step 4, also two items and a dependency outside `--stories` · `renderPlan` as a whole text
once, and once with an empty order · `--markdown` alone is exit 2 · stdout of the command starts with `# Run plan`.

**Depends on:** T09c.
