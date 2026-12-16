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
