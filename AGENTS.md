# Kataster – development entry point

This repository is the **toolkit**, not an installation of it. `.claude/`, `.opencode/` and `templates/` are the
payload that `npx kataster init` copies into a target repository.

- **Installer:** `src/cli.mjs` (commands, prompts), `src/install.mjs` (copy, merge, manifest, upgrade), `src/jsonc.mjs`
  (edits an existing `opencode.jsonc` in place – comments and formatting stay),
  `src/aliases.mjs` (German names of the CLI), `src/ci-gate.mjs` (`doctor`: CI runs the gate's commands – a warning, never a failure), `src/detect.mjs` (stack detection), `src/repo.mjs` (monorepo tooling and workspaces), `src/util.mjs`.
- **Payload:** `.claude/` (skills, agents, hooks, lib, settings), `.opencode/` (commands, agents, plugin),
  `templates/` (docs skeleton, project profile defaults, conventions template).
- **Tests:** `npm test` (installs into temp directories and asserts the result); one file: `npm run test:file <file>`. Both load
  `test/setup.mjs`, which makes the suite fast – plain `node --test` works but is slow. Node runs the tests of one file one after
  the other, so a file that passes 30 seconds in the full run is split; shared helpers go into `test/fixtures/`.
- **Docs for users:** `README.md` and `guide/`.

Rules:

- The payload must stay project-neutral. No product names, no hardcoded stack, no hardcoded language. Project facts
  come from `.claude/project.json`; examples in skills use neutral domains.
- Every new workflow file goes into both harnesses (`.claude/agents` and `.opencode/agents`, command in
  `.opencode/commands`) or is deliberately harness-specific and documented as such.
- **Never loosen a project's permissions.** A project `deny` always wins and its `ask` yields only to Kataster's own
  scripts: `src/permissions.mjs` decides where an `ALLOW` rule goes in OpenCode (in front of the rule it would
  override, or nowhere when that rule comes from an earlier config or key) and what `doctor` warns about. A settings
  file that cannot be parsed is never rewritten. A hook never rewrites a command that a `deny` or `ask` rule matches
  only as written (`.claude/lib/permission-rules.ts`) – both harnesses judge the rewritten command. The order OpenCode
  merges its configs in was measured with `opencode debug agents` (2.4.1); check it again for a new major version.
  An OpenCode agent file's rules come after every config, so the installer writes the project's rules, cut to each
  loosening agent rule, right after it (`agentGuard` in `src/permissions.mjs`, `guardAgent` in `src/install.mjs`);
  the OpenCode config is merged before the agent files are copied, and `doctor` names agent files with stale rules.
- A file the installer manages is tracked in `.claude/install.json`; project content (`CONTEXT.md`, `docs/`,
  `project.json`, `AGENTS.md` block) is not. Never make an upgrade overwrite user content. The manifest does keep the
  hash of the `AGENTS.md` block as last written (`blocks`): an edited block is a conflict, and one without a hash is
  saved to `.kataster/backup/` before it is replaced. `offered` holds the shipped hash a conflict was reported for, so
  the next upgrade says whether the template changed.
- **Write down only what the code does not show.** New and changed code gets no comments, except a link to the doc that
  holds the reason and what a tool reads; a script's header may keep its usage. Existing comments go when their code changes,
  and a reason worth keeping moves into this file or a plan first.
- Run `npm test` and `npm run typecheck --prefix .claude` before committing.

- **German names:** every command, subcommand and option of the `kataster` CLI has a German name next to its English
  one, and both work (`--dry-run` / `--trockenlauf`). `src/aliases.mjs` is the one place: the tables and `translate`,
  which `main` applies before anything is dispatched, so the payload only ever sees the English names and stays
  language-neutral. A new command or option gets its German name in the same change (ASCII, no umlauts) –
  `test/aliases.test.mjs` reads the help texts and fails without one. Output, help texts and docs name the English form.
  Slash commands, the subcommands of `q` and the scripts agents call have one name.

## Workflow contract (0.5)

The workflow is spec-driven and mechanical, not a simulated organisation:

- **No product-owner, requirements-engineer or lead-dev subagents.** The main session writes stories as a spec
  engineer with three lenses (domain, architecture, testability). Only the `ux-designer` remains on demand
  (`ui: true` / prototyping), and it never gates.
- **1-command rule:** one `type: domain` story = one command + its events on one aggregate, at most 4 Gherkin
  scenarios. `aggregate` and `command` are required frontmatter and are cross-checked against `docs/domain/events.yaml`.
- **Spec linter:** `.claude/skills/user-stories/scripts/lint-story.ts` (also `kataster lint-story`) is the gate.
  Green → `ready-for-human-review`; the user approves `ready`. No LLM pre-implementation review.
- **Research is evidence, not a specification.** Only the read-only `researcher` fetches web content (`/research`,
  `/feature --research`); findings live in `docs/research/<topic>.md` with an expiry and are cited from a story's
  `sources:`. A gated story (`risk: high` or a configured label) needs a resolvable source before
  `ready-for-human-review`; only a confirmed finding becomes a testable criterion.
- **Lanes:** `storyLane` (`lib/lane.ts`) is the one place that reads the review lane from a story's `type` and `risk`
  – `fast` (chore/task with `risk: low`: no review), `light` (chore/task otherwise, domain with `risk: low`: the
  code reviewer, `check-scenarios` in place of the acceptance tester), `full` (everything else: both). A missing risk
  counts as medium, a research-gate label outranks `low`. No skill text and no orchestrator picks a lane: the context
  pack prints it (`## Lane`), `claim` stores it, `marathon-state.ts lane` names the reviewers, and `laneErrors`
  (`merge-check`, `result … merged`) refuses a merge without them. A lane only goes up: `riskFound` in a worker's
  report raises it to `full` (`applyRaiseLane`). `chore`/`task` are built without Gherkin matching in every lane.
- **Batches:** `planBatch` (`lib/engineering.ts`) is the one place that forms a batch – the claimed story and the
  `ready` fast- and light-lane stories that depend on it in a chain, at most `limits.maxBatch` (`MAX_BATCH` = 4,
  `start-run --max-batch`, 1 = off). `claim` stores the members in `claim.batch`; the lead's ID stands for the
  batch in every later command. One worker (`worker.ts … --batch`, `implement/BATCH.md`), one branch, one review
  file, one verify, one merge; `result … merged` writes a result per story (`batchOf`). A batch only shrinks:
  `lane` cuts it to the prefix the worker's report names (`applyBatchBuilt`), and `laneErrors` refuses a merge before
  that. A full-lane story is never batched. For `in-progress`, `transitionErrors` also accepts a dependency that is
  `in-progress` with nothing left to build (`buildErrors`) – `done` still needs every dependency `done`. The
  traceability is per story: test titles and commits carry the ID of their own story.
- **Feature spec:** `docs/features/<slug>.md` holds only what exists nowhere else (goal, limit, interactions); a lasting
  rule lives in `events.yaml` and the spec names its ID (D2). The stories of an interaction are ordered through `depends_on`
  and the last one builds and tests it (D5): `buildingStory` (`lib/feature-spec.ts`) is the one place that decides it. The
  closing story (`type: feature-check`, D6) holds the criteria of the feature; `dependenciesOf` (`lib/discovery.ts`)
  derives its dependencies, `hasScenarios` says its scenarios need tests, and it is always the full lane. `checkFeature`
  decides the rules: always errors, pending ones (warnings while every story is `draft`/`review`) and a closed feature that
  is only checked for late stories; where the file is missing there is a warning at most (D8). A builder of the manual mode and
  the worker never edit the spec (D10); the builder of `kataster staffellauf` may write the change in a commit of its own, which the
  orchestrator sets aside for the user (*Proposals*). `interactions.ts` (rules in `lib/interactions.ts`) proposes candidates from the model, read-only – its
  directory is pre-approved. Plan: `docs/plans/feature-spec.md`.
- **Honest aggregates:** `status: target` (default when missing), `as-is` with evidence, or `unresolved` with an
  open hotspot. A story on an `unresolved` aggregate cannot leave `review`. `/adopt` writes `as-is`/`unresolved`,
  never an invented target.
- **Concept slices:** a layered repository is adopted by concept, not by package. The repo map marks generic layer
  packages and clusters shared stems/tables; `slice.ts` resolves globs, routes, tables, events, clusters or terms.
- **Characterization before test-first:** in the domain lane, an untested affected path gets a characterization
  test first, committed separately; a contradiction sends the story back to `review`.
- **As-is vs target:** `docs/domain/context-map.md` is the target; `/adopt` writes only
  `docs/domain/context-map.as-is.md`; the gap register links both.
- **Worker mode:** `/implement --worker ST-NNN --base <branch>` (agent `story-worker`) builds one given story up
  to a green verify and returns a JSON report (`lib/worker.ts`, `implement/scripts/worker.ts`) instead of asking:
  `ready-for-review`, `blocked` or `returned-to-review`. `blocked` is a result of equal rank – an open decision is
  never made in code. The worker starts no subagent, pulls nothing and writes neither `CONTEXT.md` nor ADRs; reviews,
  `done` and the pull request stay with the orchestrator. The cut is the same in both harnesses and enforced in the
  agent files (`disallowedTools` / `subagent: deny`); the manual mode is untouched by it.
- **Story branch:** `storyBranch` (`lib/worker.ts`) is the one place that names it, from `repo.storyBranch`
  (`{story}` = the story's file name in lower case; invalid counts as not set). Nothing parses a branch name, and a
  skill text takes it from `## Branch` in the context pack instead of building it. `doctor` has a copy of the rule in
  `src/cli.mjs` – change both. The integration branch `marathon/<date>` is not configurable.
- **Marathon:** `/marathon` (skill `marathon`, user-invoked; `.opencode/commands/marathon.md` only loads it) makes
  the main session the orchestrator, serial for now (`marathon-plan.ts` refuses `--n` > 1). The decisions are pure
  functions in `lib/marathon.ts` (`stopReason`, `reviewNext`, `orphanAction`, `mergeErrors`, …) and
  `marathon/scripts/marathon-state.ts` is the only writer of `.claude/state/marathon.json`: lock file, temp + rename,
  validated before every write; a stale lock is broken with a warning, a broken state is never overwritten, and
  `protect-files.ts` blocks hand edits. The skill text carries no decision a script can make – exit 3 means the run
  stops. How a worker is started and continued differs per harness and is documented in the skill's last table
  (`Agent` + `SendMessage` / `subagent` + `sessionID`); everything else is one text for both. The quick gate
  (`stop-gate.ts`) is off while a claim is open.
- **Adopt marathon:** `/adopt --marathon [resume]` drafts several slices without the user (agent `slice-drafter`),
  `/adopt answers` applies their answers (`adopt/MARATHON.md`, `RESUME.md`, `DRAFT.md`, `ANSWERS.md`). Decisions are
  pure functions in `lib/adopt-marathon.ts` (planner, run state, draft gate, resume) and `lib/adopt-questions.ts`
  (store, impact, document, answers, ripple); lock, atomic write and lease are the story marathon's, and
  `marathon-guard.ts` reads both runs. **Two data files:** the run state `.claude/state/adopt-marathon.json`
  (`adopt-state.ts` writes it; `adopt-questions.ts merge` moves the claim on through the same locked call) and the
  question store `docs/domain/adoption/questions-<run>.json` with its `.md` (only `adopt-questions.ts`; the user
  types after `Answer:`). `protect-files.ts` blocks hand edits of both, `adopt-draft.ts` writes neither. **The gate**
  (`draftErrors`, run by `adopt-draft.ts report` and again by `merge`) is the enforcement in both harnesses;
  `path-guard.ts --draft` and the OpenCode `edit` rules only fail earlier and mirror `isDraftPath` – change them
  together. A draft never writes `target`. **The ripple** is computed from the diff, never from what a model says
  changed; `--also` can only add. **Nothing commits or resets inside a script** – `adopt/scripts/*` is pre-approved,
  so that would get around a project's `deny`: scripts print the `git` commands and check afterwards. A failed draft
  is parked on `adopt/<run>-failed-<slug>`; a blocked or refused revision can be set aside (`revise-skip`, parked on
  `…-revision`) and the slice stays drafted until a later pass. `marathon-state.ts start-run` refuses while an adopt
  run is `running`. No budget yet. Design record: `docs/specs/adopt-marathon-plan.md`.
- **Lease:** one orchestrator and one worker per run (`lib/lease.ts`, `.claude/state/marathon-lease.json`). The hooks
  append `--caller` to `worker.ts`/`marathon-state.ts`; `start-run`/`resume` and `worker.ts start` take the lease, a
  replaced session is refused by the scripts and blocked on every tool call by `hooks/marathon-guard.ts` (wired in
  `settings.json` and the OpenCode plugin). No heuristic watches for a second worker. `worker.ts report` keeps the
  report (`marathon-reports/`) so `resume` reads it instead of starting another pass.
- **The worker's report is the source of its decisions.** The worker writes its judgement to
  `.kataster/details/ST-NNN-report.json`; `worker.ts report` checks it and keeps the report
  (`.claude/state/marathon-reports/`, hand edits blocked) together with what the reports of earlier passes decided
  and proposed (`carryReports` in `lib/lease.ts`). `workerBooks` / `withWorkerBooks` (`lib/marathon.ts`) are the one
  place that reads it: `merge-check`, `result` and `escalate` take the worker's decisions from there – for `escalate`
  and `result … failed` its open questions too – and an orchestrator's `--details` file adds only its own. The raw
  details file is never read by the orchestrator's scripts: it carries no run and no pass.
- **Decided with a default:** a worker settles a technical detail the spec leaves open with the conservative default
  and reports it in `decisions` (never blocking); a domain gap stays `blocked`. The rule lives in the implement
  skill's `WORKER.md`; the PR summary lists the decisions for the user.
- **Merge blockers:** security and data protection (personal data exposed, missing authorization, injection), a 5xx
  answer to client input and an inconsistency that breaks a domain rule are never a default, a skipped finding or an
  open question. **Only the explicit tag `merge-blocker: <kind>` blocks** – written by the reviewers, counted from
  the review file by `marathon-state.ts review`; `worker.ts report`, `merge-check` (before `git merge`) and
  `result … merged` refuse a tagged one. A fix pass, then the reviewer again (*Escalation after reviews*). The text net in
  `lib/merge-blockers.ts` never blocks: untagged look-alikes are warnings and the summary's *Possible merge
  blockers – please check*.
- **Reviewers report, never plan:** `code-reviewer` and `acceptance-tester` create no stories. Findings are fixed in
  the story or handed back as open questions.
- **Escalation after reviews:** only when the same finding survives its fix pass – a re-review marks its row
  `still open` (`countStillOpen` in `lib/review-findings.ts`; it counts only for a reviewer who had findings for a
  worker before) – or when the story has had its two fix passes (`MAX_FIX_PASSES`, `claim.fixPasses`) and a round
  still needs one. A finding that is new in a re-review gets the second pass, a merge blocker of the same kind too.
  `applyContinue` refuses a pass `reviewNext` would not give.
- **Triage:** the same rule in `implement/SKILL.md` (step 6) and `marathon/SKILL.md` (step 4). A worker gets
  blockers, majors, merge blockers and the minors a reviewer marks `fix now` in the severity cell of its review file
  (`lib/review-findings.ts`, counted by `marathon-state.ts review` like the merge-blocker tags). Every other minor is
  noted – `review` keeps its text, the summary lists it – and a question is an open question (product, domain) or a
  note; neither starts a pass. `reviewNext` gives a round of `fix now` minors alone one pass with `THEN` the merge, no
  second review (`claim.minorPass`); `openFindingErrors` refuses a merge before that pass and an open technical
  question. No step creates a story.
- **Story metrics:** `/shape`, `/feature`, `/review-stories` and `/implement` mark phases with
  `.claude/skills/metrics/scripts/story-metrics.ts`. Usage comes from harness adapters (`lib/metrics-claude.ts`,
  `lib/metrics-opencode.ts`) that return the same `Stream` shape; entries store raw tokens only, the report prices
  them. Reviews (verdict, findings per severity) are records in the same file, written by `story-metrics.ts review`
  and `marathon-state.ts review`. A skill that marks a phase uses the phase names in `lib/metrics.ts` – one skill text serves both harnesses.
  Work outside every phase belongs to the session, not to the story marked last: `unassignedEntries` writes one pot per
  session to `unassigned.json`; only a subagent that marks exactly one story (a worker) keeps its between-phase work on
  that story (files from before 2026-12-06 keep the old rule, the report says so). The worker's first action is
  `mark ST-NNN kontext start`; `marathon-state.ts` marks `orchestration` for the calling session from `claim` to `result`,
  `escalate` or `release` (`callerMarker`), so a story's number holds its orchestrator work and nothing else.
- **Orchestrator:** `kataster staffellauf` (`src/cli.mjs` → `.claude/orchestrator/main.ts`) is the unattended run as a program; the
  user's manual is *Unattended runs* in `README.md`, the design record `docs/plans/deterministic-orchestrator.md`. **E1:** a run is
  JSON – `run.json` and the append-only `log.jsonl` under `.claude/state/orchestrator/<run>/`, written only by `store.ts` (lock, temp
  + rename, validated); `gates.ts` and `proposals.ts` put gate logs and patches next to them, and `protect-files.ts` blocks hand edits
  of the directory. **E5:** it is in no `ALLOW`, nothing under `orchestrator/` goes into one, no skill, command or agent starts it, and
  it refuses to run when `CLAUDECODE` or `OPENCODE` is set (`insideHarness`) – it commits and merges, so an agent could get around a
  project's `deny` with it. **E9:** facts about a worktree come from a process run in it (`probe.ts`), never from an import: only
  `probe.ts` imports `lib/discovery.ts` or `lib/engineering.ts`. **E12:** the code judges the reviewers – `decideReview` computes the
  outcome from the findings, and a verdict can only make it stricter. **E14:** protection is a check afterwards, since hooks in an agent
  file do not run headless: after the builder's step `setAside` and the gate `protected-paths` look at what changed; what a reviewer
  leaves in a tree is stashed (`stashLeftovers`) – the plan says "after every step", the code does not check a review step's paths.
  **Commands:** a builder is told the project's commands by `commandsPart` (`prompts.ts`), from `probe.ts commands` of its
  worktree; how it uses the shell is *Shell* in `prompts/build.md`. **Before a new run** `leftoverWorktrees` (`main.ts`) is the one
  place that refuses a story whose branch another worktree holds. **Driver:** `driverAlive` (`store.ts`) – a claim of another host
  counts only while a run of the checkout is `running`; `release` goes by pid and time.
  **Base branch:** `runBase` (`worktree.ts`) is the one place that says which branch a run is cut from and opens its pull request
  against – `baseBranch` of the state (`--base`), else `repo.defaultBranch`; `createIntegration`, `isMerged` and the finish read it,
  and `pushRefusal` refuses both the default and the base branch.
  **Rules for the code:** `machine.ts`, `decide.ts`, `scheduler.ts` and `schemas.ts` import neither `node:fs` nor `node:child_process`
  and read no clock (`now` is an argument); only `machine.ts` changes `StoryRun.phase`; no file or folder of `.claude/orchestrator/`
  is named `state`, `node_modules`, `project.json` or `install.json` (`SKIP` in `src/install.mjs` would not ship it); TypeScript with
  erasable syntax, `.ts` imports, `import type`. Tests: `test/orchestrator-*.test.mjs` with `test/fixtures/orchestrator/fake-harness.mjs`.
- **Orchestrator metrics:** `kataster staffellauf` sets no marker and reads no transcript. `orchestrator/metrics.ts` builds the
  entries (model steps, key `<run>|<n>`) and `steps` (`RunStep`, every step) of a story from `story.steps` and `merge.ts`
  writes them in `books()` – the commit `ST-NNN: done`, never the story branch; an ignored file goes to the main checkout
  like the flaky log. Every part skips what is there (`run|n`, review `agent|at`), so a resumed run writes nothing twice.
  `lib/` imports nothing from `orchestrator/`: the shared shapes and rules (`RunStep`, `stepKind`, `withoutFixRound`) live
  in `lib/metrics.ts`. `kataster staffellauf export` is the one reader of the run's sessions and calls `export-run.ts` per session.
- **`touches`:** a story's planned paths (`touchesProblems`, `lib/discovery.ts`): errors for a malformed entry, warnings
  only while the story is written (a missing field and `touches: []` are the same). Planning – no review holds a story to it.
  Tests are not listed: `isTestPath` (`lib/glob.ts`) draws the line, and a test entry is a warning.
- **Parallel stories:** `pickNext` (`orchestrator/scheduler.ts`) is the one place that chooses which story starts while
  others run – `conflictKeys` (aggregate and `touches`, `*` without or for a `tech-task`), `overlaps`, the bounded passing
  of a `*` story; entries and changed files that name tests (`isTestPath`) count neither as a key nor as a deviation; `nextEntry` is it with nothing running; `pickResumed` applies it to stories taken up again by `answers`,
  `retry` and `resume` (they keep their slot). The driver (`driver.ts`) runs one runner per story, `run.parallel`
  at most; `stopReason` keeps only *new* stories from starting, the run ends when none runs. One `Mutex` for the merge, one
  for the gates (`gates.exclusive`), always in that order, re-reading story, halt and abort after the wait. A usage limit is
  one `UsageGate` for all steps. The story setup is `prepareWorktreeAsync`; the blocking `prepareWorktree` stays for the
  integration worktree, `resume` and `answers`. A halt ends the others' steps, never their calls. Plan: `docs/plans/deterministic-orchestrator.md`, T16.
- **Selection:** `selectStories` (`lib/selection.ts`, pure) is the one place that turns `--stories` / `--feature` into story IDs and
  refuses a start: a ready story of the selection with an open dependency that is outside it or not `ready`. A feature becomes a
  fixed list of its `ready` stories, kept as `only` in `marathon.json` and `run.json`; `planWave` and `planBatch` both read it.
  `kataster staffellauf` judges it in the integration worktree (`startRun`, `select`), since the checkout can be on another state than
  the base, and takes the worktree and the branch back (`dropIntegration`); `--check` and `--dry-run` read the checkout and only
  warn. `answers` passes `only` and is not judged: its stories were started already.
- **Proposals:** what a builder of `kataster staffellauf` changes that is not its to change – `isProtected` paths and the story files
  of other stories (`isProposed`, `orchestrator/proposals.ts`) – is taken off the branch before the gates: `setAside` runs in
  `verifying` before `runGates`, unless a merge stands open. The order survives a crash – patch (`<run>/proposals/st-nnn-<n>.patch`),
  `story.proposals` (one entry per patch file), then the branch (`git restore --source=<merge base>`, commit `ST-NNN: set
  aside proposed changes`, which `OWN_SUBJECT` knows); the same gate step writes the same file again. It is no event, no
  fix round and no `BlockKind`; a failure leaves the red `protected-paths` gate, which stays first. `asidePart` (all builder
  and review prompts), `criteria` (a proposed path proves `file` evidence) and `heldStories` (`scheduler.ts`: `pickNext` never
  starts a story whose file another story proposes to change) read the proposals; `waitingStories` names the ready stories that
  wait for a blocked or held story. Terminal and `summary.md` list both and the patches; `exitCode` (`main.ts`) is 3 for a
  `finished` run with a blocked or waiting story – `status` stays `finished`, finish and pull request as before. Nothing
  applies a patch: that is the user's. The checklist (`lib/engineering.ts`) joins indented follow-up lines to their item; `first`
  keeps the first line, which `criteriaProblems` accepts when no other item begins the same.
- **Nested `.claude/` payload:** Claude Code protects every `.claude/` folder, and only a `PermissionRequest` hook lifts that
  (measured, header of `orchestrator/harness/claude.ts`). `orchestrator/harness/claude-permission.ts` is the one place that
  says which protected paths a builder of `kataster staffellauf` may write – `skills/`, `agents/` and `commands/` of a nested
  `.claude/` (`writablePayload`) – and which `touches` entries the preflight warns about (`touchRefused`). The adapter passes it
  with `--settings` on the implement step only, from the main checkout, with `default` instead of `dontAsk`. It measures paths
  from `CLAUDE_PROJECT_DIR` (the input's `cwd` follows the shell's `cd`), an `ask` rule for Edit or Write turns the allow off,
  and any error prints nothing. Claude-specific on purpose; never the top-level `.claude/`; never `bypassPermissions`.
- **Code health:** `code-health.ts` (rules in `lib/health.ts`) judges the delta of a change, never the state of a repository, and gives no
  score – why is in `docs/analysis/code-health.md`. The payload has no parser: `commands.functions` prints lizard's CSV, whose exit code
  says nothing (it is not 0 when a function is over lizard's own limits). The tool gets copies with neutral names, so no path of a
  project reaches a shell. `pairFunctions` pairs by name and content, never by line: lizard names no class for TypeScript and
  Python. `doctor` has a copy of the limit rule in `src/cli.mjs` – change both. Only the code reviewer runs it (both agent files); it is
  no step of `verify.ts`, because the builder runs that and would split functions to please the counter. Plan: `docs/plans/code-health.md`.
- **Files that change together:** `change-pairs.ts` (rules in `lib/change-pairs.ts`) is read-only and in a pre-approved directory. The window ends
  at the date of `HEAD`, never today, so one commit gives one answer. The thresholds and why there is no hotspot ranking are in
  `docs/analysis/code-health.md`. How a pair is read is in both `repo-analyst` files (alike) and in `improve-codebase-architecture`.
- **Flaky tests:** `verify.ts` never runs the suite twice. A red test step is retried per failed test file, once,
  each on its own (`lib/flaky.ts`): all green → the step is green, `flaky` in `last-verify.json`, a line per file in
  `docs/stories/metrics/flaky.jsonl` (a metrics path – it never makes a tree dirty) and a section in the metrics
  report. The retry is conservative – more than `MAX_RETRY_FILES` failed files, a file that cannot be read from the
  output or no command for one file (`commands.testFile`, else derived by `retryCommand`) leaves the step red, and
  a derived retry counts only when its output names the file (`retryGreen`). Only the `test` step is retried.
  `verify.retryFlaky: false` in `project.json` turns the retry off (`retryEnabled`; only an explicit `false`, `init`
  does not write it, `doctor` does not check it).
- **Prices:** `resolvePrice` (`lib/metrics.ts`) is the one place that prices a model: the project's
  `metrics.prices` first, then the built-in list `lib/model-prices.ts` – API list prices of the Claude models with
  `PRICES_AS_OF`, for the first-party provider only. A model outside the list has no price: a family name is never
  guessed, and an ID loses only its snapshot date (`canonicalModel`). The report names the models it priced from
  the list (`listPriced`) and warns where the list is the lower of two tiers (`TIERED`). A new model is a new row
  and a new date; the prices come from the provider's pricing page, never from memory. Reports show `Uncached` and
  `Cached` tokens apart (`uncachedTokens`, `cachedTokens`) – a single sum hides that most tokens are cache reads.
  `report --as-model` prices the same entries at a model the caller names (`namedPrice`, `lib/metrics-report.ts` – it
  goes through `resolvePrice` and refuses a name without a price); the report calls it a calculation, never a forecast.
- **Trend:** `trendOf` (`lib/metrics-report.ts`) groups the stories in the order they were started. `beganAt` is the
  one place that says when an entry began – the first unassigned range of a session starts at 1970. Requests and
  prompt size come from entries a harness adapter wrote; an orchestrator entry is one step, not one request. The file
  count is read from git (`gitRaw`, read-only) – the script's directory is pre-approved.
- **Tooling install:** `toolingManager` / `toolingInstall` (`src/install.mjs`) pick npm, pnpm or bun from the profile
  (anything else is npm). The npm lock file ships to npm projects only; an upgrade removes an unmodified one elsewhere.
  `hooks/session-start.ts` has a copy of the commands – change both.
- **Local artifacts:** `artifacts.commitReviews` / `artifacts.commitMetrics` in `project.json` (default `true`, only
  an explicit `false` turns one off) keep `docs/reviews/` / `docs/stories/metrics/` local. The mechanism is the
  `.gitignore` entry `updateGitignore` adds (it never removes a line): scripts see only what `git status` lists, so
  they carry no switch beyond the `finish` hint. The rule for skill texts is *Local artifacts* in the `metrics` skill;
  a skill line that says to commit one of the directories names the local case (`install.test.mjs` checks it).
- **Run export:** `kataster export-run` (`metrics/export/export-run.ts`) writes one session – no story needed – as
  `kataster.run` JSON (`metrics/schema/run-export.schema.json`, a `version` field). It reads through the metric
  adapters (`Adapter.record` returns the streams with their `steps`); there is no second reader of a transcript.
  `lib/run-export.ts` assembles, redacts, clips and checks; `writeRun` is the only way a document becomes a file and
  refuses one that breaks the schema or still holds a known secret pattern (`lib/redact.ts`: `redactor` replaces,
  `leaks` checks – the same pattern list). No option turns the redaction or the gate off. The format describes what
  happened, never how a consumer shows it. A new field is optional or raises `version`. The script stays out of
  `metrics/scripts/`: that directory is pre-approved in `ALLOW`, and a script that reads any local session and
  writes to a path of the caller's choice must not run for an agent without a prompt (`run-export.test.mjs`).
  Version 2: `lib/run-commits.ts` is the only reader of a repository (`--repo`); a `git commit` in a shell command is
  a `commit` event next to its `tool` event, matched by the printed hash, else by subject within the session's time
  in every ref and the reflog (the call's commit before a later squash) – no match is flagged in `match`, never
  guessed. Private harness files (`harnessFiles` in `lib/redact.ts`) are exported without content (`withheld`)
  unless `--include-harness-files`; that option does not touch the redaction.
- **Context pack:** `story-context.ts` keeps what an implementation needs and points to the rest; `lib/pack.ts` holds
  the pure parts. An open hotspot is whole, a decided one is `HS-n` and the first sentence of its resolution; an ADR is
  one line and a superseded, rejected or deprecated one is left out (counted) unless the story names it; the data model
  is the block of the story's aggregate, found by the ID in a `##`–`####` heading (both layouts of the templates). The
  glossary files are `glossary` in `project.json` (`glossaryPaths` in `lib/config.ts`, default `["CONTEXT.md"]`; the
  pack and `check-language.ts` read them all); the installer and `doctor` have a copy of the path rule in `src/util.mjs` –
  change both. The OpenCode `slice-drafter` names the glossary files in its `edit` rules, so the installer writes the list
  into that file (`drafterGlossary`); a changed `glossary` reaches it with `upgrade`.
- **Query:** `q` (`domain-model/scripts/q.ts`, `kataster q …`) answers from the discovery files; `lib/query.ts` holds the pure
  parts (a `QueryData` in, text and the same content as data out) and the script is the only reader of files. Read-only
  and index-free: every call parses the files again, so there is nothing to invalidate. One renderer per kind of element –
  `story-context.ts` shares `yamlBlock` and `pack.parseAdr`. A linked element is `ID – Name`, what is left out says so; an
  unknown ID or section is exit 2 with the three nearest. `feature-pack` opens the three best contexts and names the rest.
  A skill says *ask, read a whole file only to edit it*; an agent without a shell (`researcher`, `domain-architect`) gets
  no shell for it. `ALLOW` carries `domain-model/scripts/*`; the script must stay read-only (`query.test.mjs`).
  `q adr hygiene` (`adrHygiene`) proposes candidates for tidying the decision log and is never a gate; the thresholds are
  `ADR_TOPIC_MENTIONS` and `ADR_TOPIC_WORDS`, and what becomes of them is in `architect/HYGIENE.md`.
- **Story archive:** finished stories may lie in `docs/stories/done/`. The status decides, never the folder: a finished story outside it is normal, an open
  one in it a warning. `lib/story-path.ts` is the one place that says which path is a story file, and of which ID – pure, so `orchestrator/` may
  import it (E9). A pattern of its own is a gate that stays green for an archived story (`spec-unchanged`, `isProposed`). `archive-stories.ts`
  is the only one that moves a file, `lib/story-links.ts` rewrites the links; it commits nothing (its directory is pre-approved).
  Plan: `docs/plans/story-archive.md`.
- **ADRs are living documents:** one decision, one file, edited in place once the user has decided the change; git is the
  history. No hook guards an accepted ADR. Who works without the user still never changes one: `story-worker` (`path-guard`),
  the builder (`isProtected`, set aside as a proposal) and the slice drafter (`adrErrors`). The rule is in `architect/ADR-FORMAT.md`.
- **What is written down:** the rule for target projects – only what the code does not show, no comments in code but links to
  docs – is in the `engineering-conventions` skill; `build.md`, the code reviewer, the `AGENTS.md` block and
  `docs/workflow.md` carry its short form. Change them together.
- **Skill size:** `implement`, `marathon` and `adopt` keep the normal path in `SKILL.md` and a case that not every
  session meets in its own file, named in `SKILL.md` where the case starts (`WORKER.md`, `BATCH.md`, `REVIEW.md`, `FINISH.md`,
  `PROTOTYPE.md`, `SPIKE.md`, `FOUNDATION.md`; `RESUME.md`, `HARNESS.md`, `END.md`, `BATCH.md`; `MARATHON.md`, `RESUME.md`,
  `DRAFT.md`, `ANSWERS.md`). `test/skill-size.test.mjs` holds the sizes, that every named file exists, that the worker
  rules are still in `SKILL.md` + `WORKER.md` and that the single-slice flow of `adopt` matches its fixture. A new case
  is a new file, not a longer `SKILL.md`; a harness-specific text goes into a file of its own.
- **Agent model and effort:** every Claude Code agent pins `model` and `effort` in its frontmatter (never `inherit`,
  never `max`; table in the README, checked by `test/agent-settings.test.mjs`). A project overrides only these two
  through `agents` in `project.json`: `src/agent-settings.mjs` renders them into the file as `copyWorkflowDirs` copies
  it, so the manifest hash is the hash of what was written. OpenCode agents carry no model – it needs a provider.
- The installer prunes the retired workflow files named in `OBSOLETE` (only manifest-tracked, unmodified ones), so a
  removed agent disappears on upgrade without touching optional extras or user files.
