# Ideas from the Kerker field report

Source: "Papas Software-Fabrik – drei Wochen in Zahlen" (blog.kerker.app/software-fabrik, 2026-12-15) – 203 stories,
about $1,800 at list prices, marathon first-pass rate 57 % (Regent expansion: 1 of 16). Plus the idea of a feature spec.

Status: a collection of ideas. The old `/marathon` gets no new features; what concerns a run goes into the open tasks of
`docs/plans/deterministic-orchestrator.md`, marked **[Nachtrag]** there.

| # | Where it went |
|---|---|
| 1 | T10 (reset time from the harness), T13 (waiting, `usageLimitWaitMinutes`), T16 (one wait for all runners) |
| 2 | T08b |
| 3 | T09, **changed**: the fix diff is added to the re-review, the whole diff stays. Our own measurements say a re-review on the delta already misses most known merge blockers; T17 measures whether the fix diff alone is enough |
| 4 | for a run already covered by T14 (usage is read right after each step); measuring from `/bootstrap` on is open |
| 5 | shares per kind of step and first-pass rate in T14 and T17; the trend and "cost on another model" are open |
| 10 | **not pursued for now:** with `effort: medium` the acceptance tester found no tagged merge blocker in our measurement (`docs/analysis/reviews-nachweis.md`); the model per step is configurable anyway |
| 12 | flaky tests in the run's summary: T08b, T11; the docs and the switch are open |
| 6–9, 11, 13, 14 | open, independent of the orchestrator. The feature spec reaches a builder through `story-context.ts`, so no task has to wait for it |

## Steps

| # | Idea | Problem in the report | Size | Settle first |
|---|---|---|---|---|
| 1 | **Usage limit:** recognise it as a stop reason of its own, park the state, `resume` by itself at the reset time | the run stops and needs a manual restart; real overnight runs are rare | M | How does the run learn the reset time? |
| 2 | **Base preflight:** `verify` on the base branch before `claim`; red → stop with "environment broken" | stale reference images cost a whole run | S | – |
| 3 | **Delta re-review:** a second pass reviews the fix diff and the earlier findings only (changed, see above) | reviews were 45 % of Regent's cost, 13 of 16 stories needed a second pass | M | When is a full review still due? (merge blockers) |
| 4 | **Safer metrics:** measure from `/bootstrap` on; save usage at the end of a phase instead of reading old transcripts (`cleanupPeriodDays`) | no metrics before ST-096, sessions deleted | M | – |
| 5 | **Richer metrics report:** break down the "between phases" pot; trend of cost per story against context and repository size; cost on another model | 54 % "between phases"; stories get more expensive for an unknown reason | M | – |
| 6 | **Feature spec** (see below) | stories are built in isolation, interactions surface only in review (ST-192, ST-206) | L | `/grilling`, then a design note |
| 7 | **Interaction lens** while writing stories: which states of other stories does this one touch → `depends_on` or a hotspot | as 6 | S–M | together with 6 |
| 8 | **Feature-level criteria** ("simulation without hangs") that hold once every story of the feature is `done` | ST-206 failed on a criterion only ST-207 could meet | M | part of 6 |
| 9 | **Simulation and property tests** as a neutral pattern in `engineering-conventions` / `tdd` | the simulation found the bugs, no single test did | S | – |
| 10 | **Model and effort per agent:** Sonnet for mechanical checks (`check-scenarios`, acceptance in the `light` lane) | almost everything ran on Opus | S | measure quality first |
| 11 | **A readable version for people** (follows from 6) and **ADR hygiene** (propose merging or superseding) | 99 ADRs, 212,000 words – "hardly anyone will read it all" | S–M | after 6 |
| 12 | **Flaky tests:** state in the docs that nothing is hidden; a switch to turn the retry off; list tests that are flaky only in CI | the author rejects retries ("they hide the flakes") | S | – |
| 13 | **Architecture questions** in `/bootstrap` / `architect`: deterministically testable? package boundaries? CI fast and cheap as it grows? – questions, not prescriptions | "takes the typing off my hands, but not the architecture" | S | – |
| 14 | **`doctor`:** check that CI runs the same gate command as the local verify | 82 of 373 pipelines red, a private repository pays for minutes | S | – |

## Feature spec (for 6–8 and 11)

One file per feature, linked through the stories' existing `feature: <slug>`. A level between the initiative
(`/shape`, before the decision) and the story.

**In – only what exists nowhere else:** the goal in prose · interactions between stories · feature-level criteria ·
cases deliberately deferred · references to feature-wide hotspots.

**Out – stays at its source:** terms (glossary), rules and invariants (domain model, by ID), scenarios (story),
decisions (ADR). The story list and its status are generated from the frontmatter.

**Safeguards:** the linter forbids Gherkin in the spec and checks every ID; a size limit; the context pack shows the
goal, the interactions this story touches and the feature-level criteria, and links the rest.

**Open:** its own status, or derived? Who writes back an interaction found while building (orchestrator or person,
never the worker)? How much goes into the pack? The 1-command rule stays as it is – the spec builds nothing.

## Confirmed – leave as is

The 1-command rule and the scenario-to-test check · only people set `ready` · a worker parks a story instead of
guessing · the marathon report with decisions and open questions · stop on an environment failure instead of
repairing it.
