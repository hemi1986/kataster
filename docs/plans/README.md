# Order of work

The one list across all plans: the open tasks in the order they are built. What a task contains stands in its plan and
nowhere else. The pull request of a task ticks its line here; a new idea becomes a task in a plan first, then a line here.

Plans: [orchestrator](deterministic-orchestrator.md) (`T…`) · [feature spec](feature-spec.md) (`F…`) ·
[feedback from issues](issue-feedback.md) (`I…`, `D…`) · [code health](code-health.md) (`H…`) ·
[story archive](story-archive.md) (`A…`)

- [x] **T09** – reviews as JSON
- [x] **I1** – the heading of the ADR log in the artifact language (#76). Before F1, because there is no release between F1 and F4
- [x] **F1** – the type `feature-check`
- [x] **F2** – the spec: parser, rules, gate
- [x] **F3** – context pack and `q feature`
- [x] **F4** – candidates, skills and docs
- [x] **T09b** – findings for other stories of the feature
- [x] **T09c** – `--dry-run` rehearses the run (#75)
- [x] **T09d** – reviewers report findings for other stories; minors alone are a `pass`
- [x] **I2** – simulation and property tests, architecture questions (#75; ideas 9 and 13)
- [x] **D1** – may a model read the stories of a run side by side before it starts? Decided: not now, again after T17 (#75)
- [x] **T10** – Claude adapter
- [x] **I3** – stories that need a person, and the run plan as Markdown (#75)
- [x] **T11** – conflicts, finish, push, pull request
- [x] **T11b** – the builder runs no gate; the gate reuses only its own run
- [x] **T12** – questions document and answers
- [x] **T13** – resume, interrupt, retry
- [x] **T13b** – usage limit, rate limit, cost without a harness price (shortened)
- [x] **T14** – metrics and run export
- [x] **T15** – `touches` in story and skills
- [x] **T16** – parallel stories
- [x] **T16b** – one name: `kataster staffellauf` (`kataster run` stays as an alias)
- [ ] **T17** – measurement; the user approves the cost first. No longer blocks T18
- [ ] **D1, second look** – with the blocked stories counted in T17
- [x] **T18** – `kataster staffellauf` is the recommended unattended run, documented; `/marathon` stays
- [x] **T19** – findings from the first real runs
- [x] **T20** – doctor checks the CI gate; switch and docs for flaky tests
- [x] **T21** – the metrics report: trend, and the cost on another model (idea 5)
- [x] **T22** – ADR hygiene: `q adr hygiene` and how to merge or supersede (idea 11)
- [x] **H1** – does a ranking of files predict fixes? Hardly: no hotspot ranking
- [x] **H4** – code health of a change: `code-health.ts`
- [x] **H5** – the delta as evidence for the code reviewer
- [x] **H2** – pairs of files that change together: `change-pairs.ts`, with what is left of H3
- [x] **H0** – propose a complexity rule for the linter when a stack is chosen
- [ ] **H6** – look again after 10 stories with H5
- [x] **A1** – every reader knows `docs/stories/done/` (#145)
- [x] **A2** – `archive-stories.ts` moves the finished stories; same release as A1
- [x] **A3** – skills, templates and docs for the folder

Done before this list: T01 to T08b.

Open ideas without a task: number 4 (metrics from `/bootstrap` on) of
[the field report ideas](../specs/blog-feedback-ideas.md).
