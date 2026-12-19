# Ideas from the Kerker field report

Source: "Papas Software-Fabrik – drei Wochen in Zahlen" (blog.kerker.app/software-fabrik, 2026-12-15) – 203 stories,
about $1,800 at list prices, marathon first-pass rate 57 % (Regent expansion: 1 of 16). Plus the idea of a feature spec.

Status: a collection of ideas; 15 and 16 come from the author's feedback in issue #75. The order of the resulting tasks
stands in `docs/plans/README.md`. The old `/marathon` gets no new features; what concerns a run goes into the open tasks of
`docs/plans/deterministic-orchestrator.md`, marked **[Nachtrag]** there.

| # | Where it went |
|---|---|
| 1 | T10 (reset time from the harness), T13 (waiting, `usageLimitWaitMinutes`), T16 (one wait for all runners) |
| 2 | T08b |
| 3 | T09, **changed**: the fix diff is added to the re-review, the whole diff stays. Our own measurements say a re-review on the delta already misses most known merge blockers; T17 measures whether the fix diff alone is enough |
| 4 | saving at the end of a phase: `mark … end` writes the entries, the session hooks collect the rest; for a run T14 (usage is read right after each step). Measuring from `/bootstrap` on is open: a marker needs a story or a feature |
| 5 | shares per kind of step and first-pass rate in T14, the "between phases" pot per session since the session pots (`unassigned.json`); the trend and "cost on another model": T21 |
| 10 | **not pursued for now:** with `effort: medium` the acceptance tester found no tagged merge blocker in our measurement (`docs/analysis/reviews-nachweis.md`); the model per step is configurable anyway |
| 12 | flaky tests in the run's summary: T08b, T11; the docs and the switch: T20. A list of tests that are flaky only in CI is not built: Kataster only sees what `verify.ts` itself ran, such a test is in the CI log |
| 6–8 | planned in `docs/plans/feature-spec.md` (F1–F4); the part inside a run is T09b of the orchestrator plan |
| 9, 13 | I2 of `docs/plans/issue-feedback.md` |
| 11 | open, independent of the orchestrator. The feature spec is the readable version of idea 11; ADR hygiene is still open |
| 14 | T20 |
| 15 | T09c |
| 16 | a decision after F4 and T09c: D1 of `docs/plans/issue-feedback.md` |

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
| 15 | **Rehearse a run** (#75): `--dry-run` shows what the run builds, where it ends and what it leaves, with the reason | 34 escalations and 24 open questions in 27 runs; a missing dependency shows only at night | S–M | – |
| 16 | **A model reads the stories of a run side by side** before it starts (#75) | as 15, for what code cannot see | M | It contradicts "No LLM pre-implementation review": the user decides |

## Feature spec (for 6–8 and 11)

Decided on 2026-12-15 and planned in `docs/plans/feature-spec.md`.

## Confirmed – leave as is

The 1-command rule and the scenario-to-test check · only people set `ready` · a worker parks a story instead of
guessing · the marathon report with decisions and open questions · stop on an environment failure instead of
repairing it.
