# Changelog

## 0.23.0 – 2026-12-31

A minor release: finished stories can lie in a folder of their own, and the GitHub sync works with many stories.

- **A folder for finished stories.** `node .claude/skills/user-stories/scripts/archive-stories.ts` lists the `done` and `superseded` stories, and `--write`
  moves them to `docs/stories/done/`, rewrites the relative links in the Markdown files below `docs/` and prints the commands for a commit of its own. An
  open story that lies in the folder is moved back. Every script, the hooks, the gates of `kataster staffellauf` and the sync read both
  folders. The script refuses while a run is open or story changes are not committed. Nothing moves by itself, `upgrade` moves nothing, and nothing changes for a
  project without the folder (#145).
- **Fix: the GitHub sync works with many stories.** `backlog-status.ts` and `backlog-pull.ts` stopped with `spawnSync gh ENOBUFS` once the
  issue list was larger than 1 MB. They now read up to 10,000 issues (was 1,000), and a repository with more is an error instead of a
  silently shortened list whose missing stories were reported as `orphan` (#145).

**Upgrade.** No story moves until you run `archive-stories.ts --write`. With a backlog sync, a moved story whose links changed needs
a push; the script names those stories.

## 0.22.0 – 2026-12-26

A minor release: ADRs are living documents, only what the code does not show is written down, and the code reviewer sees what a story does
to the functions it touches.

- **Superseded ADRs in a folder of their own.** A project may move its superseded ADRs to `docs/adr/superseded/`. `kataster q adr`,
  the context pack and the adopt marathon read both folders. `kataster q adr hygiene`
  lists an ADR in the folder that is not superseded, and `HYGIENE.md` in the `architect` skill says how to move them (#135). Nothing
  changes for a project without the folder.
- **ADRs can be changed.** One decision has one file, and it says what holds today: once the user has decided a change, the ADR is
  edited in place. No hook blocks an accepted ADR any more, and there is no second file and no `## Editorial changes` log; git keeps
  the history. The marathon worker, the builder of `kataster staffellauf` and the slice drafter still change no ADR on their own.
- **Fewer ADRs.** The tidy-up merges ADRs into one of them and deletes the rest once the links are moved. `q adr hygiene` lists
  replaced ADRs that can go, and `History in the text` (was *Changed in place*) also finds the old change logs.
- **Only what the code does not show is written down.** Docs hold reasons, decisions, domain rules and outside constraints. New and
  changed code has no comments, only links to docs (`// ADR-0007`), domain IDs and what a tool reads. The code reviewer checks it
  (`minor · fix now`); `docs/engineering/conventions.md` can set another rule.
- **Fix: the hooks guard a project that is opened through a symlink.** A file that did not exist yet counted as outside the project:
  `protect-files` let it through, and an agent with a limited write scope could not create a file it is allowed to write.
- **Code health of a change.** `.claude/skills/implement/scripts/code-health.ts` compares the functions of the changed files with the base
  branch and names those that are over a limit and new, crossed it or grew. It needs a tool that prints the CSV of lizard in
  `commands.functions`; limits in `health`. A hint, not a gate: the code reviewer runs it as evidence for its code smells, and a number
  alone never starts a fix pass.
- **Files that change together.** `.claude/skills/adopt/scripts/change-pairs.ts` names pairs of source files that git shows changing together,
  pairs across packages first. The `repo-analyst` of `/adopt` and `/improve-codebase-architecture` use it as a lead to hidden dependencies.
- **A complexity limit for new projects.** Once the stack is chosen, `/bootstrap` asks whether the linter should refuse functions above a
  limit (recommended: 15). The user decides, the foundation story that sets up `lint` carries the number. Existing code gets no such proposal.

**Upgrade.** `adr.editorialHeading` in `.claude/project.json` has no effect any more and can be deleted, and `doctor` no longer
checks it. Existing ADRs and comments stay as they are; `q adr hygiene` shows what to tidy.
Code health needs no setup: without `commands.functions` the reviewer only sees which files grew.

## 0.21.0 – 2026-12-24

A minor release: an unattended run can be held to selected stories or to one feature.

- **A run of selected stories or one feature.** `/marathon --stories ST-036,ST-037` and `/marathon --feature <slug>` build only those
  stories, in the usual order; `resume` keeps the selection, and a stuck story never lets another one in. `kataster staffellauf`
  has `--feature` too (German `--merkmal`), also with `--base`. A feature stands for its stories that are `ready` when the run
  starts (#131).
- **A selection that cannot be built does not start.** When a selected story depends on an unfinished story the run would not build,
  the run refuses and names it. For `kataster staffellauf --stories` this is new: before, the story waited until the run ended.
  `--check` and `--dry-run` warn, and the rehearsal says `(not selected)` instead of `(not in --stories)`.

**Upgrade.** Without `--stories` or `--feature` a run is planned as before, and a run started before the upgrade goes on unchanged.
A script that calls `kataster staffellauf --stories` with a story whose dependency is unfinished and not selected now gets exit 1
instead of a run that leaves the story: select the dependency too, or leave the story out.

## 0.20.0 – 2026-12-20

A minor release: `kataster staffellauf` can run on a feature branch, and what a field report of unattended runs found is fixed.

- **A run on a feature branch.** `kataster staffellauf --base <branch>` (German `--basis`) cuts the run from `origin/<branch>`
  instead of the default branch and opens its pull request against that branch, so a larger feature can be built in several runs
  and reach the default branch as one pull request. The run keeps the branch in `run.json` (`baseBranch`): `answers`, `resume` and
  `retry` go on against it, and the finish never pushes it. `--dry-run` and `--dry-run --markdown` name the base branch, and
  `--check --base` warns about a branch that is neither local nor on origin yet. A run that starts from a branch origin does not
  have says to push it: the pull request at the end needs the branch on origin.
- **The builder is told how to use the shell.** In a field report (#75) builders of `kataster staffellauf` gave up on refused
  commands: `cd <worktree> && git …`, `git -C` and test commands they had guessed. The build rules now have a *Shell* section
  (plain commands from the worktree, one per call, files through the write and edit tools), and the builder's task names the
  project's `commands.test`, `commands.testFile`, `commands.typecheck` and `commands.lint` as the forms of its checks.
- **`--check` knows more.** With Claude Code it asks for an allow rule for `commands.testFile` too. In both harnesses it warns
  about the commands the harness refused in the newest run, up to five of them, with the path of that run's summary.
- **A leftover worktree is an error before the run.** A new run (`--check` and `--dry-run` too) refuses a story whose branch
  another worktree holds – mostly one an earlier run left for a blocked story – and names what frees it: `retry`, `answers`,
  `resume` or git. Before, the run verified the base first and failed at the story.
- **A changed hostname no longer locks the checkout.** The driver removes its claim by process ID and time. A claim of another
  host counts only while a run of the checkout is `running`, and the refusal names `driver.json`.

**Upgrade.** Nothing turns red and nothing needs a change. Without `--base` a run is cut from the default branch as before; a
`run.json` written before has no `baseBranch` and goes on against the default branch. A project with `commands.testFile` and no
allow rule for it gets a new warning from `--check`; a run that is resumed in a worktree from before the upgrade tells its
builder no commands, as before.

## 0.19.0 – 2026-12-19

A minor release: in `kataster staffellauf`, the Claude builder can write product payload under a nested `.claude/`.

- **Payload under a nested `.claude/`.** Claude Code protects every `.claude/` folder at any depth, and no allow rule
  changes that. The builder of a run can now write files below `skills/`, `agents/` and `commands/` of a nested one
  (`workspace/.claude/skills/…`) – never the `.claude/` at the root, and no other protected folder. A `deny` of the
  project still wins, and an `ask` rule for `Edit` or `Write` turns it off.
- **A warning before the run.** A story whose `touches` reach a nested `.claude/` path the run cannot write is named by
  the preflight (`--check` too), so you can write those files by hand or take them out of the story.
- **A refused protected path stops the builder at once.** It returns `blocked` with a question that names the paths,
  instead of spending fix rounds on a write that stays refused.

**Upgrade.** Nothing turns red and nothing needs a change. With `permissionMode: dontAsk`, the builder step now starts in
Claude Code's `default` mode with one `PermissionRequest` hook passed on the command line – unattended it refuses the
same calls, no setting is written, and the reviewers stay as configured. OpenCode is unchanged.

## 0.18.0 – 2026-12-19

A minor release: the metrics report shows whether stories get more expensive, and a query names what there is to tidy in
the decision log.

- **Trend in the metrics report.** From six stories on, `report` groups the stories in the order they were started: cost,
  tokens, requests per story, tokens per request and the repository's tracked files. A story that got more expensive shows
  whether its context grew or it took more steps.
- **The same work on another model.** `report --as-model <model>` prices the same tokens at another model's prices and
  compares them with what the work cost. A name without a price is refused. It is a calculation, not a forecast – another
  model takes other steps.
- **ADR hygiene.** `kataster q adr hygiene` reads `docs/adr/` and lists the `proposed` ADRs, accepted ADRs that were changed
  in place, replacements that do not hold and binding ADRs that look like one topic. It changes nothing and is no gate.
  `HYGIENE.md` in the `architect` skill says how to turn the list into proposals – the user decides each one.
- **Fix:** `report --since` dropped a session's first work outside a phase, and such a pot showed `1970-01-01` as its start.

**Upgrade.** Nothing turns red and nothing needs a change. The trend appears by itself once there are six stories.

## 0.17.0 – 2026-12-19

A minor release: German names for the `kataster` CLI, what the first real runs of `kataster staffellauf` showed, and two checks
around CI and flaky tests.

- **CI and flaky tests.** `kataster doctor` warns when the project's CI files run neither `verify.ts` nor the `lint`,
  `typecheck` and `test` commands of `project.json`. `verify.retryFlaky: false` turns the retry of failed test files off;
  the README says where a flaky file shows up.
- **German names.** Every command, subcommand and option of the `kataster` CLI also has a German name (`kataster einrichten
  --trockenlauf`, `kataster staffellauf stand`); the English ones work as before, and `kataster --help` lists both.
- **Findings from the first real runs of `kataster staffellauf`.** Tests no longer count for `touches`: stories that both
  change tests can run side by side, a changed test is no deviation, and the linter warns about a test path in `touches`.
  What a story changed outside `touches` is one short note in a section of its own. A later pass of a builder or reviewer
  reports only what is new, so decisions and findings are not listed several times. A story is told what an earlier run in
  the same checkout found about it. `answers`, `resume` and `retry` take `--max-stories` to raise the limit of a run.

**Upgrade.** Nothing turns red. Every English name works as before. `kataster doctor` may show one new warning, `CI runs the
gate`; it never fails. `verify.retryFlaky` is optional and the retry stays on without it. A test path in a story's `touches`
is now a warning of the linter – take it out, tests no longer count.

## 0.16.0 – 2026-12-18

A minor release: `kataster staffellauf`, the unattended run, is complete and the recommended way to build several stories
without you. It shipped as an early `kataster run` in 0.15.0; that name stays as an alias.

- **Both harnesses.** OpenCode and Claude Code (`--harness claude`) run the same steps.
- **A whole run.** Conflicts, a final check, push and pull request; `resume`, `retry` and Ctrl+C; a wait instead of a block
  for a provider outage, a rate limit or a usage limit.
- **Questions and answers.** A blocked story writes its questions into one document; `kataster staffellauf answers` takes the
  answers and goes on.
- **Parallel stories.** `--parallel n` (1 to 4) builds stories side by side where their aggregate and `touches` allow it.
- **Changes that are yours.** What a builder changes in the glossary, an ADR, a feature spec or another story's file is taken
  off the branch and kept as a patch for you, instead of costing a fix round.
- **A rehearsal.** `--dry-run` plays the run without a model and prints the plan (`--markdown`).
- **Metrics from the run's steps** and `kataster staffellauf export`.

Two real runs built a whole feature of seven stories: the first, with `--parallel 2`, built and merged six of them in just
under three hours, with every merge free of conflicts; the second built the closing feature check in 35 minutes. No story
blocked. Not measured: whether the JSON reviews find as much as the reviews of `/marathon`.

**Upgrade.** Nothing turns red. `kataster run` behaves as before; a new run works on `staffellauf/<date>`, and a run started
before the upgrade finishes on `marathon/<date>`. `upgrade` does not add the `orchestrator` block – a project without it runs
on the same defaults. `touches` is optional. `/marathon` is unchanged.

The details, newest first:

**`kataster staffellauf` is the recommended unattended run, and documented (T18).** The README has a section of its own,
*Unattended runs*, that a new user can follow from top to bottom: when to use it, a first run step by step, setup and permissions for
Claude Code and OpenCode, every configuration key with its default, questions and answers, interrupting and resuming, parallel
stories, limits and cost, how a story goes through, a table of what you see, why and what to do, and the exit codes.
`guide/concepts.md` has the state diagram of a story and says who decides what. Nothing in the run changed.

- `kataster init` writes `orchestrator: { harness: "opencode", maxParallel: 1 }` into `project.json`. `upgrade` never adds the block:
  a project without it runs on the defaults, which are the same.
- `/marathon` works as before and names `kataster staffellauf` first; it never starts it. The `AGENTS.md` block and
  `docs/workflow.md` say that the user starts it in a terminal and an agent never does.
- The README says what has been measured: the orchestrator has run in real projects; whether its JSON reviews find as much as the
  reviews of `/marathon` has not been measured.


**Fixes.**

- The third Ctrl+C on `kataster staffellauf` now ends the harness processes and gate commands it started (each runs in a
  process group of its own) before it quits with exit 130; before, they ran on until the next driver ended them.
- The `user-stories` skill says that a criterion checked by measuring (position, size, duration, colour) names its tolerance.
  A story was blocked because a measured position had none and the tester kept finding smaller deviations.

**One name: `kataster staffellauf`.** *Staffellauf* is German for relay race – every story hands the baton to the next. The
unattended run, which shipped as `kataster run`, has this name from now on; `kataster run` stays as an alias with the same
behaviour and exit codes, without a warning.

- `kataster staffellauf` takes everything `kataster run` took (`--dry-run`, `status`, `answers`, `resume`, `retry`, `export`, …).
  Usage, terminal output, summary, questions document, pull request, hook messages, agents, skills, `README.md`, `guide/`,
  `templates/` and `AGENTS.md` name only the new command. The summary and the pull request title read *Staffellauf <run>*.
- A new run works on the branch `staffellauf/<date>` (`runName` takes a prefix; `/marathon` keeps `marathon/<date>`). A run name
  is taken when `staffellauf/<run>` or `marathon/<run>` exists, locally or on `origin`, or when its worktree directory does, so
  a run from before the upgrade and a new one on the same day never share a run ID, its state or its questions document.
- A run that was started before the upgrade goes on under its old branch: it resumes, finishes and pushes `marathon/<date>`.
  The finish pushes `staffellauf/` and `marathon/` branches and no others.
- Not renamed: `.claude/orchestrator/`, the key `orchestrator` in `project.json`, the export format `kataster.run`,
  `kataster export-run`, `/marathon` and `/adopt --marathon`.

**Changes that are yours to make, multi-line criteria and an honest end of a run.** Field report of a real run: a story
lost a fix round to a glossary change, one to the `criteria` gate and one to a review, and the run ended `nothing-left` with exit 0.

- A builder of `kataster run` that changes what is not its to change – the glossary, an ADR, a feature spec, the harness
  files, `AGENTS.md`, another story's file – no longer costs a fix round. Before the gates the orchestrator takes those
  changes off the branch (commits since the merge base, the working tree and untracked files) and keeps them as a patch,
  `<run>/proposals/st-NNN-<n>.patch`, with the paths in the story's state (`proposals`). The order survives a crash: patch,
  state, branch (`git restore --source=<merge base>`, commit `ST-NNN: set aside proposed changes`). The gates then run on
  what is left; a changed `verify.ts` is never executed. If setting aside fails, the gate `protected-paths` is red as before.
- The prompts know it: builders and reviewers get a section *Set aside for the user* with the paths and the patch (cut at
  20 000 characters). A builder whose criterion or finding asks for such a change makes it in a commit of its own and ticks
  the item; a reviewer counts it as made and never reports it missing. A path that was set aside proves a criterion as
  `file` evidence. The OpenCode `story-builder` no longer denies `CONTEXT.md`, `docs/adr/*` and `docs/features/*`.
- A story whose file another story proposes to change does not start in that run (`pickNext`); what depends on it waits by
  itself.
- A checklist item may run over several lines: indented lines that follow it belong to it. The `criteria` gate takes the whole
  text, or its first line when no other item begins the same.
- The end of a run: a new section *Waiting* (terminal and `summary.md`) names every ready story of the selection that waits,
  directly or through others, for a blocked or a held story – with the reason. *Proposed changes – apply them before you
  merge* lists each patch; the terminal prints `git -C <integration worktree> apply --3way --index <patch>` and says to
  commit and push afterwards. A run that leaves a story blocked or waiting is still `finished` (and still pushes and opens its
  pull request) but exits 3 – go on with `answers` and `retry`, not `resume`, which refuses a finished run.
- Fix (T16): after `answers`, `retry` or `resume`, stories that were blocked one after the other could be under way together
  and ran side by side without the overlap check – two with the same stored slot ran with the same `KATASTER_SLOT`. They now
  start by the scheduler's rule (`pickResumed`), each in the slot it had. `startMore` also reads the state again after a wait
  for a usage limit, so the stop reason no longer uses an old budget.

**Parallel stories (T16 of `docs/plans/deterministic-orchestrator.md`).**

- `kataster run --parallel n` (1 to 4, over `orchestrator.maxParallel`, default 1) builds up to n stories at the same
  time. A story holds conflict keys from its start until it is `done` or `blocked`: its aggregate and every path of its
  `touches`. Stories whose keys overlap never run together; a story without `touches` (missing, or the template's
  `touches: []`) and a `tech-task` hold `*` and run alone. A story that waits for that may be passed by later ones, at most
  n times. The scheduler (`scheduler.ts`, pure) chooses; with n = 1 and in `--dry-run` it chooses as before.
- Merges go one after the other, the second after a rebase and a gate run of its own; the gates too with
  `orchestrator.gates.exclusive` (the default). A story's setup (`npm install`) is an asynchronous process, so the others
  go on while it runs. Every story has a slot, `KATASTER_SLOT`, 0 to n-1, for ports and databases of its own.
- A usage limit holds up the whole run: one reset time for all, no model step and no story starts before it, gates and
  merges go on, one line in the terminal. A halt (a harness that cannot be used, Ctrl+C) lets every runner end its step in
  hand and start none; `resume` takes up every story under way in its slot.
- Files a story changed outside its `touches` are a note on the story and in the summary under *Other notes*; nothing
  stops for them.
- Fixes: the metrics report no longer shows `$0` for an entry without a model whose harness cost is 0 although tokens were
  used – it has no price. `touches: []` is the same as a missing field for the linter.

**Metrics and `touches` (T14, T15 of `docs/plans/deterministic-orchestrator.md`).**

- `kataster run` writes the metrics of a story itself, from the steps its state holds – no markers, no transcript. With
  the books of a merged story (`ST-NNN: done` on the integration branch, never a commit on the story branch) the story's
  `docs/stories/metrics/ST-NNN.json` gets one entry per model step (phase `implementierung`, `fixes` or
  `review-<agent>`, key `<run>|<n>`), a `steps` list with every step including the gates and the merge, and the
  reviews. A resumed run writes nothing twice. With `artifacts.commitMetrics: false` the file stays in the main checkout.
  A file without `steps` (older ones) stays valid.
- `story-metrics.ts report`: a story's report has a table of its steps; the overview has cost, tokens and time per kind
  of step (build, fix, each reviewer, gates, merge) with their share in percent, the share of stories without a fix round,
  and the time spent waiting for a limit on its own line. An entry without a model counts the harness's own cost figure.
- `kataster run export <run> --out <dir>` writes the sessions of a run as `kataster.run` files (one per session – a
  builder's session over several rounds is one file) and `index.json` with every model step, its round and file. A session
  that is not found is a warning and has no file.
- Stories have an optional `touches:` – the paths or globs they are expected to change. The linter fails on an absolute
  path, `..`, a backslash or an empty entry, and warns about a missing field or a directory that does not exist while a
  story is `draft`, `review` or `ready-for-human-review`. Planning, not a specification.

**Usage limits and cost (T13b).**

- `kataster run` waits for a subscription's usage limit until it resets, up to the new
  `orchestrator.limits.usageLimitWaitMinutes` (330, `0` never waits), instead of stopping and waiting for you.
  `run status` shows the reset time.
- After a rate or usage limit, a step that had reached a session starts in a new one with the full prompt (a first build
  as `resume`, a review from scratch). A provider outage still continues in the same session.
- Where the harness reports no cost (OpenCode with a subscription says 0), it is computed from the price of the step's
  model, so `--budget-usd` counts it. `--check` warns about OpenCode steps without a price when a budget is set.
- Fixed: a re-review cut off by a stop lost what the builder had said about the findings.

**Resume, interrupt, retry (T13 of `docs/plans/deterministic-orchestrator.md`).** A `kataster run` that was cut off or
stopped can be taken up again, and a blocked story tried again.

- `kataster run resume [<run>]` goes on with a run after Ctrl+C, a crash, a `kill -9`, an expired login or a failed push.
  It brings the worktrees back to what the state says (nothing is reset or cleaned; what is in the way is stashed), does
  not merge a merged story again and refuses once the integration branch is merged.
- `kataster run retry ST-NNN` tries a blocked story again. The builder is told again what it still owes, so findings are
  not merged unfixed.
- Ctrl+C once lets the step in hand end, twice stops it, a third time quits. A setup or merge that the Ctrl+C broke does
  not block the story. The `kataster` command now waits for the run; before, the first Ctrl+C gave the terminal back while
  the run went on.
- The processes a run starts are recorded while they run; the next run ends what a killed one left behind.
- A step that crashes or times out is tried again with the same order: only a first build becomes `resume`.
- `protect-files` blocks a hand edit of any checkout's `.claude/state/orchestrator/`, so a builder in a worktree cannot
  reach the run's state in the main checkout.
- In OpenCode, `protect-files` is now asked about every file a `patch` names; before, a `patch` was not checked at all.

**A provider outage blocks no story.** When the provider was down for a few minutes, `kataster run` blocked one story after
the other as `step-failed` and ended as `nothing-left`.

- A 5xx, a broken stream or a lost connection is now `unavailable`, not a crash – with both harnesses. The step waits like
  for a rate limit (1, 2, 4 … minutes, up to `rateLimitWaitMinutes` in all), says so in the terminal and goes on in the same
  session. It is no attempt and no blocked story.
- An outage that outlasts the limit stops the run with `harness-unavailable` and the provider's message; the story keeps
  its phase and its worktree.

**Questions document and answers (T12 of `docs/plans/deterministic-orchestrator.md`).** A blocked story of `kataster run`
no longer ends in the summary alone.

- When a story blocks and when the run ends, the run writes `.kataster/questions-<run>.md`: the builder's questions, the
  `domain` and `product` questions of every review round, and for a `still-open`, `fix-rounds` or `review-block` story
  without a question of its own one with `A` (one more round) and `B` (accept the finding). A merge blocker is never
  accepted: `B` sends the story back to planning.
- `kataster run answers [<run>]` applies what was typed and goes on: the same run while the integration branch is open,
  a new run of the continued stories once it is merged. Applied answers land in `docs/stories/OPEN_QUESTIONS.md`.
- What the user answered is in every full prompt of the story, reviews included (*Decided by the user*), and an accepted
  finding is not an earlier finding of a later review.
- `answers --budget-usd <n>` sets the cost limit of the whole run that goes on. A new run keeps the old run's limit; in the
  same run a used-up limit refuses the answers that would continue a story, before anything is applied.
- The adopt marathon's answer parser moved to `lib/questions-doc.ts`; `adopt-questions.ts` re-exports it.

**The builder runs no gate; the gate reuses only its own run (T11b of `docs/plans/deterministic-orchestrator.md`).** In a
`kataster run` the full suite ran more often than needed, and gate 5 trusted a state file the builder could write.

- The build prompt tells the builder to run only the tests it works on and the type check – never `verify.ts`, the whole
  suite or the browser tests. The orchestrator runs them as a gate after every pass.
- The gate after a builder pass runs `verify.ts` without `--reuse`. The merge gate reuses only the orchestrator's own last
  run of the story, kept in the run's directory (`verify-<ID>.json`) and copied into the worktree before the run; a state
  file the builder left is overwritten, never read.
- `protect-files` blocks a hand edit of `.claude/state/last-verify.json`.

**Conflicts, finish, push and pull request (T11 of `docs/plans/deterministic-orchestrator.md`).** `kataster run` now brings a
run to a pull request.

- A conflict is a round: a conflicting rebase is aborted and tried as `git merge --no-commit --no-ff`, which names the
  files that really conflict; where it runs clean it is committed without a builder. Otherwise the builder resumes with
  the merge standing, resolves it and finishes with `git commit --no-edit`. A branch that holds a merge commit is
  updated by merge from then on. The `committed` gate is red while a merge is not finished and where a committed file
  holds both conflict markers; the reviewer whose findings the resolution answers is the last one that is due now.
  A crash during a conflict order keeps the order. A conflict round that ends blocked – the builder answers `blocked` or
  `spec-wrong`, the step fails, no fix round is left – aborts the merge standing in the story's worktree.
- The finish (`finish.ts`): a last `verify.ts` of the integration branch without `--reuse`, `summary.md` (also the text of
  the pull request, redacted, cut at 60 000 characters), `git push -u origin`, `gh pr create` or `gh pr edit`. A red final
  check makes the pull request a draft (an open one that is ready is made one with `gh pr ready --undo`; a green check never
  changes the state of an existing pull request); no `origin` means no push and no error; a failing push or `gh` stops the run with
  the new reason `finish-failed`. `--no-push`, `orchestrator.finish.*` and what `run.json` recorded at the start decide.
- `siblingFindings` no longer hands a builder the interactions found about a story that is already done; the summary lists
  the interactions it could not have used.

**Stories that need a person, and the run plan as Markdown (I3 of `docs/plans/issue-feedback.md`, #75).** A run no longer
starts a story whose work only a person can do, and the rehearsal can be read as a document.

- A checklist item that starts with `(human)` (any case, ticked or not) marks it. `kataster run` never hands out a story with
  one – `nextEntry` skips it, so the stories that depend on it wait as before. The rehearsal lists it under *Not built by this
  run* as `needs a person: <first item>` (`(+n more)`), also for a story named by `--stories`, and names it in the
  `waits for` of its dependants (`ST-005 (needs a person)`). Nothing is guessed from the words of an item. No linter rule,
  no frontmatter field, no change to the gates or the prompts.
- `kataster run --dry-run --markdown` prints the rehearsal as a Markdown document: every story of the order with file, type
  and lane, dependencies, `touches`, open questions and criteria, where the run ends, what it leaves, and four questions to
  check by reading. Stdout only, no file; `--markdown` without `--dry-run` is exit 2. `--dry-run` alone prints what it did
  before while no story has the marker.
- `user-stories` says where the marker belongs; the help text of `kataster run` names Claude Code as well.

**Findings of the first whole run with Claude Code (2026-12-16).**

- The builder rules (`prompts/build.md`) now say that `docs/stories/BACKLOG.md` and `DONE.md` are generated – a hook writes
  them again when a box is ticked – and that the builder neither commits, resets nor edits them; the clean working tree
  leaves them out. The gates already put them back. Both builders of that run had tried to reset them, and every attempt was refused.
- A refused command is one line in the summary: `describeDenial` (Claude Code) and `describePermission` (OpenCode) fold every
  run of white space, line breaks included, into one space before they clip – a heredoc no longer spreads over the `notes` of a story.
- README: `Bash(mkdir *)` is recommended for Claude Code (`dontAsk` refuses `mkdir -p`); a file written through the shell is refused.

**`kataster run --harness claude` (T10 of `docs/plans/deterministic-orchestrator.md`).** The orchestrator now runs its steps
with Claude Code as well as with OpenCode: `--harness claude`, or `orchestrator.harness` in `.claude/project.json`; one harness
serves a whole run.

- New adapter `.claude/orchestrator/harness/claude.ts`: one `claude -p --output-format stream-json --json-schema` process
  per step, the prompt on stdin, `--session-id` for a new session and `--resume` for a continued one. It reads the last
  result line and the last `rate_limit_info`, and maps what it finds to the failures the run already knows: a login that is
  refused, a limit (waiting until the reported reset time and a minute more – only for `status: "rejected"`), a used-up
  budget, a session that is not there, a timeout, an abort, a crash with the end of stderr. A step loads no MCP server of
  the user (`--strict-mcp-config`, plus the repository's `.mcp.json`) and starts no subagent, question or scheduler. The
  cost is the cost of the call, never the cumulative total of a resumed session. A remaining budget of zero starts no
  process and is `budget` (the program refuses `--max-budget-usd 0`). The output is decoded as a stream, so a character
  that falls between two chunks stays whole. The adapter writes no permission or setting.
- `code-reviewer` and `acceptance-tester` list `StructuredOutput` in `tools:` (Claude Code agents only): with a `tools:` list
  and without it, `--json-schema` returns no structured answer. Existing projects get it with `kataster upgrade`.
- `kataster run --check` for Claude: version 2.1.259 or newer, the three agents (and the tools list), the repository
  trusted (the entry of the Git main folder; a trusted folder above it does not count), and a warning for missing allow
  rules for `Edit(/**)` (with `dontAsk` only; any `Edit` entry counts, `Write` does not), `git add`, `git commit` and the
  test commands – the settings of the repository and of the user count, `.claude/settings.local.json` does not (a worktree has no such file).
- The test suite runs four flows of the run over the real adapter and a stand-in program: the fast lane to `done`, a light
  story with a fix round and a re-review, a bad answer with its retry, and a session that is not found. The other flows of
  T08 and T09 run over the fake harness only.

**Simulation and property tests, and three questions for the architecture (I2 of `docs/plans/issue-feedback.md`, #75).** A
simulation found the hang that no single test found; the skills now say when to write one.

- New `tdd/simulation.md`, read when a story is a process over many steps or a rule of the form "whatever happens, X holds":
  property tests against an invariant of `events.yaml`, a seeded simulation that also checks the process ends, replayable
  seeds in the suite, a found failure as an ordinary example test. It names no library; a new one is the user's decision.
  `tdd/SKILL.md` points to it.
- The `architect` skill has a section *Ask what keeps it testable and affordable* (replayable core, checked module
  boundaries, time and cost of the checks); `/bootstrap` asks the three questions in *Shape*. An answer that passes the ADR
  criteria becomes an ADR, every other one a line in `docs/engineering/conventions.md`.
- The seam catalog of `templates/conventions.md` has a row *Process over many steps* (simulation). A scenario of a closing
  story may be proven by a simulation (`user-stories`). No new gate: existing projects get the file with `upgrade`.

**Fixed: `kataster run` refused to start after a cold start of OpenCode.** The first `opencode serve` after hours can take
over 30 seconds to answer (measured with 2.5.1), and the checks before a run ended with "does not list its agents: …
timeout". They now ask again for up to two minutes while the server runs, and the server has 90 instead of 30 seconds to
report its address. An agent that is really missing is still reported after 30 seconds. The very first check,
`opencode --version`, has 120 instead of 15 seconds: with a cold disk cache it alone took up to 18 seconds. When it times out,
the message no longer tells you to install OpenCode.

**Findings for other stories of the feature (T09b of `docs/plans/deterministic-orchestrator.md`, D10 of
`docs/plans/feature-spec.md`).** `kataster run`: when a builder finds that its work means something for another story of
the feature, the next story of the same run knows it – nobody edits a file.

- The builder's JSON has a new required field `interactions` (`{ story, effect }`, the ID of **another** story; empty when
  there is nothing). A finding about the builder's own story is refused like any other rule of the output.
- The run state keeps them per story, without a double, for every result – a blocked or `spec-wrong` story keeps them too –
  and the feature of each story (`feature`, read by `probe.ts backlog` with `featureOf`). A run state written before this
  change has neither field and stays valid: `kataster run status` shows it as before.
- The full implement prompt and the review prompt get `## Found by other stories of this run` right after the context pack,
  only when there is something to say: the reports of the other stories of the same feature, those that name this story
  first, at most 20 and "… N more". One line per entry. A prompt without entries is unchanged. `prompts/build.md` says
  that `docs/features/` is never changed; the review rules got no rule for it here – T09d adds one, see below.
- Not yet: the run's summary does not list the findings for the user – that part comes with the summary of T11.

**Reviewers report findings for other stories; minors alone are a `pass` (T09d of `docs/plans/deterministic-orchestrator.md`).**
Measured in a real run (2026-12-16, one feature, five stories): all five builders returned `interactions: []`, while two
findings about another story came from a reviewer, whose JSON had no field for them – they stayed in `notes`, and the
other story never saw them. And in two of three fix rounds the acceptance tester said `fix` for a single `fixNow` minor,
which cost a second review.

- The review JSON has the same required field `interactions` as the builder's; both schemas use one definition. The rule
  "not the story of this step" holds for both steps, in one place, with one message.
- The state keeps what a reviewer reports like what a builder reports – at every verdict, `block` included, and also while
  another reviewer is still due. The run state, the review records and the files in `docs/reviews/` are unchanged, and a
  state written before stays valid. The part `## Found by other stories of this run` now closes with "Reports of the
  builders and reviewers of those stories, not decisions: …"; heading, line form, order and limit stay.
- What belongs in `interactions` is said once, in one line, for the builder and the reviewers: three cases that always
  belong there (a case this story leaves to another one, a rule of the model the code does not keep yet because another
  story builds it, a state the code makes reachable that the command of another story has to respect), and that the pack
  naming the rule is no reason to leave such a case out. The reviewers get one more sentence: a finding can stand in both
  lists. `prompts/build.md` and `prompts/review.md` carry the matching rule.
- The verdict words of the review rules: minors alone are a `pass`, also with `fixNow` – the builder fixes them and the
  story merges without a second review; a gap the reviewer wants to see again is a `major`. The code did not change here:
  `semanticErrors` still accepts a `fix` for `fixNow` minors alone, and the acceptance tester is sent again for it (a retry
  would cost more than the review, and a wrongly rated rule break would pass unchecked). The agent files are unchanged.

**The rehearsal (T09c of `docs/plans/deterministic-orchestrator.md`, issue #75).** `kataster run --dry-run` plays the run
through instead of listing the backlog: you see before the start which stories the run builds, where it ends, what it
leaves and why. No model call, no branch, no worktree, no file changed; exit 0, also with stories left or open questions.

- The output has up to four parts: the **order** the stories would be built in, if each of them ends `done` – a chain
  A → B → C appears whole, although B and C wait for A today – and the line where the run would end (`max-stories`,
  `foundation-gate`, `nothing-left`, with the detail the real run gives); **Not built by this run**, one line per story with
  the reason (`does not exist`, `is draft, not ready`, `waits for ST-005 (not in --stories)`, `waits for ST-005 (does not
  exist)`, `waits for ST-005 (draft)`, `after the stop`); **open questions in the model** – the open hotspots whose ID, or
  whose `refs`, stand in the file of a story of the order, where a builder may not decide and could stop. An empty section is
  left out, except the order.
- It uses the decisions of the real run, not copies of them: `nextEntry` picks the story (the driver uses it too, the
  behaviour of the run is unchanged), `stopReason` decides whether it may start, `runLimits` forms the limits from the
  configuration and `--max-stories` / `--budget-usd` for `startRun` and the rehearsal alike. A budget cannot be predicted;
  with one set, a line says so. `--stories` selects as in a run. A dependency a story waits for is played first, so a
  `feature-check` story stands after the stories of its feature.
- `probe.ts rehearsal` reads the checkout once (the ready stories, the status of every story, the hotspots per ready
  story); `rehearse` and `renderRehearsal` (`orchestrator/rehearsal.ts`) are pure. The rehearsal reads your checkout, a
  run starts from the base: the warning about uncommitted stories stays, the base is still not verified.

## 0.15.0 – 2026-12-16

A minor release: the feature spec, and the first version of `kataster run`.

- **Feature spec.** `/feature` writes one short file per feature with the interactions between its stories, and one closing
  story with the criteria of the whole feature. Each builder sees the part that concerns its story.
- **`kataster run`, an early version.** Code instead of a model steers the run: OpenCode only, one story at a time, reviews in
  every lane, the result on a local integration branch. Not there yet: Claude Code as the harness, push and pull request,
  `resume`, answers to open questions, parallel stories. `/marathon` is unchanged and stays the way to run several stories.

**Upgrade.** Nothing turns red: a feature without a spec is a warning at most, and the `orchestrator` block and
`adr.editorialHeading` are optional.

**Candidates, skills and docs for the feature spec (F4 of `docs/plans/feature-spec.md`), with four follow-ups to F3.**

- `interactions.ts <slug> [--json]` (`user-stories` skill, rules in `lib/interactions.ts`) proposes the pairs of stories that
  interact, from the model only: a policy with an event of one story in `when` and the command of the other in `then` (both
  directions), two stories with an event in `fed_by` of the same read model, the same aggregate. Partners are the other open
  stories of the feature (not the closing story) and `done` stories of other features – at most 10 per story, the rest is
  counted ("12 more share AGG-Order"). A pair a spec interaction holds is marked `(noted)`; superseded stories take no
  part. Read-only (its directory is pre-approved), exit 0 also without a pair, exit 2 for an unknown slug.
- `/feature` (step 5) runs it for a feature of two or more stories, writes `docs/features/<slug>.md` and the closing story and
  lints the spec; `/review-stories` lints the spec and shows goal, limit, interactions and the closing story's scenarios
  above the approval table; the `user-stories` skill has a section *Feature spec and closing story*; the `implement` skill
  names `feature-check` beside `domain`. README, `guide/concepts.md`, `AGENTS.md`, `templates/docs/workflow.md` and
  `templates/docs/stories/README.md` describe the spec; `kataster lint-story --help` says it takes a spec file. The skills say
  that a warning on the spec blocks the next status change, and that a closing story has `## Task` in place of `## Story`.
- A first real `/feature` run (five stories) wrote a spec that passed the linter, but dropped three candidate pairs without a
  word. `/feature` now notes why a pair inside the feature is no interaction, and `/review-stories` shows it before the
  approval.
- Follow-ups to F3: the comment on `featureStories` and the F3 entry no longer say that `q` uses it (`featureView` in
  `query.ts` builds the same shape from the story rows); the pack leaves out an empty goal or an empty limit with its label
  and blank lines; `q feature` is tested with a superseded and an open closing story; `q feature <slug>` is in the README
  and in `templates/docs/workflow.md`.

**The feature in the context pack and `q feature` (F3 of `docs/plans/feature-spec.md`).**

- The context pack of a story whose feature has at least one other story (not `superseded`) gets a section *Feature `<slug>`*
  right after *Dependencies*: the goal, the limit as a list, the stories of the feature with their status, and the
  interactions that name this story – each says whether this story builds and tests it, another story builds it
  (*Not here – ST-044 builds it*), it is `temporary` (*leave it* / *this story ends this state*) or the order is not settled.
  A story without an interaction gets neither the heading nor the closing paragraph; a story that no spec names still gets
  the list of stories, and an unreadable spec one line in place of the texts. The pack reads the file with `parseFeature`,
  never fails because of it and does not change for a story without a feature.
- The closing story gets every interaction and, in place of the paragraph, what it has to do (write the scenarios as
  tests against what is there; fix the code as far as the documented rules say what is right; else it is blocked).
  *Dependencies* lists only what is outside the feature, and not at all when nothing is.
- The rule IDs of the interactions a story builds (and of those without an order, and all for the closing story) join the
  IDs the pack picks from `events.yaml`; an interaction another story builds adds none.
- `q feature <slug>` (`--json`): goal, out of scope, every interaction with the story that builds it, all stories with
  their status, the closing story and whether the feature is closed; a feature that only stories name is answered without
  the texts; an unknown slug is exit 2 with the three nearest. `q feature-pack --feature <slug>` shows the same answer
  (*Feature `<slug>`* replaces *Stories of feature*); an unknown feature stays exit 0 with *No story matches.*
  The story rows of `q` carry `deps`.
- `featureStories` (`lib/discovery.ts`) is the one view of the stories the feature rules read; `featureCheck` and the pack
  share it. `q` reads no files, so `featureView` (`lib/query.ts`) builds the same shape from its story rows.

**The feature spec: parser, rules, gate (F2 of `docs/plans/feature-spec.md`).**

- `docs/features/<slug>.md` holds what exists nowhere else: `Goal`, `Out of scope` and the `Interactions` between stories –
  each names two or more stories and a rule ID of `events.yaml` or `temporary`. `lib/feature-spec.ts` (pure) parses it
  (`parseFeature`, at most 800 words, no scenarios) and checks it (`checkFeature`, `buildingStory`, `lateStories`).
- Always errors: the grammar, a story that does not exist or is superseded, an interaction without a story of the feature,
  an outside story that is not `done`, a closing story named, a rule that is not in the model, a second closing story, and a
  story that is added after the closing story has started (reported on that story). Pending – warnings while every story is
  `draft` or `review`, errors from the first `ready-for-human-review` on, and the change to `ready-for-human-review` or `ready`
  is refused with the reason (`story-status.ts`, also `--feature <slug>`): no closing story, stories of an interaction without
  an order, the building story (the one that reaches the others) does not name the rule, a rule that is an open hotspot.
- A closed feature (the closing story is `done`) is only checked for late stories, and the `validate-docs` hook refuses an edit
  of its file. Without a file there is a warning at most (two stories in `draft`/`review`, a run over all stories); a closing
  story without a readable spec is an error on the story. `lint-story.ts` takes a spec file as its target.
- A spec file whose name is no kebab-case slug is an error; no story could name its feature.
- Neither builder can change `docs/features/`: the orchestrator's (gate, OpenCode agent rule) and the marathon's `story-worker`
  (path guard, OpenCode agent rule). `docs/features/README.md` is seeded;
  `feature-template.md` is the example.

**The type `feature-check` (F1 of `docs/plans/feature-spec.md`).**

- A closing story, `type: feature-check`, holds the criteria of a whole feature as 1 to 4 Gherkin scenarios. It needs `feature`
  and a `## Task`; a checklist item, `aggregate`, `command` and `events` are errors; more than four scenarios is a warning in
  `draft` and an error in `review` and `ready-for-human-review`. The lane is always `full`, so `planBatch` never batches it.
- Its dependencies are derived: `dependenciesOf` (`lib/discovery.ts`) adds every other story of the feature that is not
  `superseded`. The closing story cannot go to `in-progress` or `done` while one is open (the message names them), a story
  added later holds it back without an edit, and a story that depends on it is a cycle. The same function serves the cycle
  check, the backlog order, `backlog-health.ts` and the context pack. `BACKLOG.md` shows `all of <slug>` in *Depends on*. The
  tracker gets only the written `depends_on`.
- `hasScenarios` ("its scenarios need tests") joins `isDomain` ("a story on the domain model"): `buildErrors`,
  `check-scenarios.ts`, the metrics weight, the *Test titles* block of the context pack and gate `criteria` use it.
- `testTitles()` marks a skipped test (`it.skip`, `test.todo`, `test.fixme`, `xit`, `xtest`, `xdescribe`). A closing story's
  scenario with only a skipped test has no test; `check-scenarios.ts` and the `done` refusal say "(only a skipped test)". A
  domain story counts a skipped test as before. A skipped surrounding `describe` is not seen.

**The heading of the ADR log in the artifact language (I1 of `docs/plans/issue-feedback.md`, #76).**

- An optional key `adr.editorialHeading` in `.claude/project.json` names the heading of the log of editorial changes in an accepted
  ADR, so a project whose ADRs are not in English does not need the one English heading. `protect-files.ts` counts every `##`
  section with that heading or with `Editorial changes` – the English one always stays valid, so a project that sets the key
  later keeps its older ADRs, and renaming the heading of a log is an editorial change like any other. No built-in translation.
- `doctor` has a check *ADR log heading* and names a value that is not valid (empty, more than one line, a leading `#`, not a
  string). `init` and `upgrade` do not write the key. `ADR-FORMAT.md`, the architect skill, `README.md` and `guide/install.md` say
  so.

**Orchestrator, fix found in the second real run: a reviewer's technical question no longer stops a story.**

- `kataster run` blocked a story on any technical question of a reviewer, even one whose recommendation was to change nothing,
  and two real blockers of the same round never reached their fix round. Such a question is now noted with the
  recommendation, as in the marathon. A reviewer who cannot let the story pass without the answer says `block`.

**Orchestrator, fix found in the first real run with a review: plain test titles for a checklist story.**

- The build rules of `kataster run` did not say that the tests of a chore or task carry no `ST-NNN:` in their titles. The builder
  put it there, the traceability gate refused it, and a fix round went into renaming tests. The rules say it now, and the
  error of `check-scenarios.ts` names the repair instead of only "matches no scenario".

**Orchestrator, step 9 of 18 (T09 of `docs/plans/deterministic-orchestrator.md`): reviews as JSON.**

- `kataster run` builds stories of every lane. The lane's reviewers run one after the other, each in a new session, and answer
  with JSON; code decides what follows (`decideReview`): merge, a fix round, or the story waits for the user. Stories of the
  light and the full lane are no longer skipped.
- `orchestrator/reviews.ts`: findings get an ID per story (`CR-n`, `AT-n`), an old one that is `still-open` is taken over, and
  `docs/reviews/ST-NNN-code-review.md` and `-acceptance.md` are rendered from the run's state, committed as `ST-NNN: review
  round <n>` and rendered again at the merge. With `artifacts.commitReviews: false` they are only written.
- A re-review sees the whole diff and, behind the old findings, what changed since the last review – not after a rebase, with
  a merge commit in between, or when that part is too long.
- A review step that fails puts the reviewers of the round back, so a retry judges all of them together.
- The agent files of `code-reviewer` and `acceptance-tester` end with a section `## Structured output` in both harnesses; it
  applies only when the task asks for JSON. Nothing else in them changed.

**Orchestrator, fix found in the first real OpenCode run: the preflight waits for the agents.**

- `kataster run --check` (and the start of every run) reported `OpenCode agent story-builder is missing … run kataster
  upgrade` in a repository that has the agent files. OpenCode 2.4.1 answers the first `GET /api/agent` of a fresh
  server with `[]` and lists the project's agents about three seconds later; the adapter asked once. It now asks again
  (every 0.5 s, up to 30 s) until `story-builder`, `code-reviewer` and `acceptance-tester` are listed, and `open` does
  the same before the first session so the first step does not meet a server that has not loaded them. Only a list that
  stays short is reported.

**Orchestrator, step 8b of 18 (T08b of `docs/plans/deterministic-orchestrator.md`): the base is checked, the flaky log stays off the branches.**

- **The base is verified before the first story.** Once per new run, and only when a story can start: the integration
  worktree gets the project's own setup (`commands.install`, `worktree.copy`) and `verify.ts` runs there. Every story is
  cut from this base, so a red one would turn the verify gate red for each of them and the builder would spend its fix
  rounds on an error that is not its own. Red – or a setup that fails – ends the run with no story started and no model
  call: status `finished` (nothing to resume; the next run is cut from the repaired base), reason `integration-red`,
  exit 1, the end of the output on the terminal, the log in `<run>/base-verify.log`, the integration worktree removed
  (the branch stays). Green: a line `base-verify` in `log.jsonl`. There is no switch to skip it; `--check` and
  `--dry-run` leave it out and say so.
- `gates.ts`: `runVerify` – gate 5 and the base check use the one function; `GateReport.flaky` carries the files the
  verify JSON names. `docs/stories/metrics/flaky.jsonl` is treated like the generated backlog files: a story branch never
  has it (restored before the gates, reset after them – in the story worktree and in the integration worktree), and a
  flaky file is a note `flaky: <file>` on the story.
- The books (`merge.ts`) write the log on the integration branch: one line per flaky file of the story and, with the first
  merge, those of the base check, in the commit `ST-NNN: done`. A log that git ignores (`artifacts.commitMetrics: false`)
  is written in the main checkout and nothing is committed for it.
- `verify.ts` does not append to the flaky log when `KATASTER_ORCHESTRATED=1` (a builder could commit the line, and the
  rebase of the next story would conflict), and `--reuse` keeps `flaky` in its JSON, so a test that wobbled for the
  builder is not lost on the way. Without the variable nothing changes.

**Orchestrator, step 8 of 18 (T08 of `docs/plans/deterministic-orchestrator.md`): the first run.** `kataster run` exists –
one story of the fast lane, with OpenCode, one at a time, from `ready` to `done` on the integration branch.

- `kataster run [--stories …] [--max-stories n] [--budget-usd n] [--no-push]`, `--check`, `--dry-run` and `status
  [--json]` (`orchestrator/main.ts`, started through `src/cli.mjs` like `export-run`). The checks before a run: Node,
  a git main checkout, `.claude/` committed, `yaml`, no marathon, adopt run or other driver, the `orchestrator` block,
  the adapter's `preflight`; warnings for uncommitted stories, an `envFile` that is not copied and no check command.
  Inside a Claude Code or OpenCode session the command refuses with one line (plan E5); `--parallel` above 1,
  `--harness claude`, `resume`, `answers` and `retry` are named as later tasks, exit 2.
- `orchestrator/driver.ts`: `startRun` (integration worktree, first state) and `drive` – one runner. It takes the first
  startable story of the integration branch, sets its worktree up, and applies one event per phase: the builder step
  (`runStep`), the gates (`runGates`), the merge. `transition` decides the next phase, `stopReason` whether another story
  may start; a refused login, an interrupt or a red integration branch stop the run (exit 3), a blocked story does not.
- `orchestrator/merge.ts`: the merge queue of 5.8 without the conflict round – rebase (a merge after a conflict
  resolution, E18), the gates once more, `git merge --no-ff`, the check that the merge has the story branch's tree, then
  `story-status.ts done`, the backlog, the repository map, the checks and the commit `ST-NNN: done`. A conflict is
  aborted and blocks the story; a dirty integration worktree, a tree that differs or a failing bookkeeping call is
  `integration-red` and nothing is repaired.
- Stories of the `light` and `full` lane are skipped with a line (`needs reviews (T09)`); a builder's `riskFound` that
  raises the lane blocks the story the same way.
- `machine.ts`: `step-failed` is now also allowed in `merging` (a row the plan's table 5.2 does not have) – T08 blocks a
  conflicted story with it until the conflict round exists.
- `marathon-state.ts start-run` and `adopt-state.ts start-run` (and `answers-start`) refuse while an orchestrator run is
  `running` (`runningOrchestratorRun` in `lib/lease.ts`).

**Orchestrator, step 7 of 18 (T07 of `docs/plans/deterministic-orchestrator.md`): builder agent, prompts, `runStep`.**
Still no command – what one LLM step is made of, and how its answer is checked.

- `story-builder` (Claude Code and OpenCode): the agent of an orchestrated build – Sonnet at `high`, no subagents, no
  questions, the worker's permission cuts. Its text is short; the task names everything it needs. `story-worker` is
  unchanged.
- `orchestrator/prompts.ts` builds the prompts in the parts and order of plan 5.9 – task, rules, context pack, files,
  state, detail, diff, earlier findings, output – each part a pure function from text to text. `prompts/build.md` holds
  the builder's rules; the paragraphs on defaults and merge blockers are those of `implement/WORKER.md` (a test holds
  them equal). `prompts/review.md` is the frame for a reviewer. With OpenCode the schema is part of the prompt.
- `orchestrator/step.ts`: `runStep` calls the adapter and deals with the harness as plan 5.6 says – `auth` stops the run
  and blocks no story; a rate limit waits (hint, else 1, 2, 4 … minutes, up to `rateLimitWaitMinutes`) and is no
  attempt; `budget` and an interrupt stop the run; a missing session starts a new one with the full prompt; a timeout or
  crash gets one more try; an answer that fails the schema or the rules gets one retry in the same session. `semanticErrors`
  (the table of 4.4) and `normalizeReview` are exported and tested rule by rule. After a review `HEAD` must not have moved
  and what it left in the tree is stashed. Every step writes `steps/<st-nnn>-<nn>-<step>.json` (prompt, every answer,
  checked result) and returns the `StepRecord` for the caller to append.
- `test/fixtures/orchestrator/fake-harness.mjs`: an adapter that works through a list of functions and really writes
  and commits files – the adapter of the run tests to come.

**Orchestrator, step 6 of 18 (T06 of `docs/plans/deterministic-orchestrator.md`): the OpenCode adapter.** Still no
command – the part that runs one step headless in OpenCode and always ends in a `StepReply`.

- `orchestrator/harness/opencode.ts`: `createOpenCodeAdapter()`. `open` starts a private `opencode serve` (loopback,
  random port, random password, its own process group); a step is a session with the agent, model, working directory and
  environment of the request, with `question` and `subagent` denied. An open permission request is refused (`reject`)
  and listed in `denials` – it never holds the step. The JSON of a step is read from the text of the newest message
  (whole text, else the last ```json block, else first `{` to last `}`); text without an object gives `output:
  undefined`. `usage` counts the messages since the prompt only, so a continued session is not counted twice.
  Failures are replies, never exceptions: `auth`, `rate-limit` (with `Retry-After`), `timeout` and `aborted` (the
  session is interrupted first), `session-not-found`, `crash`.
- `preflight` checks the version (2.4 or newer), that a server starts and that it lists `story-builder`,
  `code-reviewer` and `acceptance-tester`, without a model call. `close` stops only the server it started and what that
  server started – SIGTERM, after a grace period SIGKILL – and never touches another one.
- No endpoint with `experimental` in its path. The shapes were measured against OpenCode 2.4.1 and are written at the
  top of the file; `test/fixtures/orchestrator/opencode-server.mjs` plays them back.

**Orchestrator, step 3 of 18 (T03 of `docs/plans/deterministic-orchestrator.md`): verify with JSON, quiet hooks.**
Still no command – what a gate reads from a red step, and hooks that stay out of an orchestrated step.

- `verify.ts --json <file>` also writes `{ ok, at, commit, steps: [{ name, ok, skipped?, advisory?, output }] }`. Every
  step then runs through `captured` (its output is shown as before); `output` is the last 20 000 characters without
  colour codes, on a red step only. An advisory step carries `advisory: true` and never turns `ok` red. A failed test
  step keeps the suite's output and the retries' after it; tests that were flaky are listed in `flaky`. `--reuse`
  without a run writes `{ ok: true, reused: true, at, commit, steps: [] }`. A file of an earlier run is removed first.
  Without the option nothing changes – output, exit code and `last-verify.json` are the same.
- `stop-gate.ts`, `session-start.ts` and `metrics.ts` end at once with exit 0 when `KATASTER_ORCHESTRATED=1`; the
  OpenCode plugin gives such a server no status block and no idle gate. `protect-files.ts`, `bash-guard.ts`,
  `validate-docs.ts` and `code-check.ts` still run.

**Orchestrator, step 1 of 18 (T01 of `docs/plans/deterministic-orchestrator.md`): the state machine.** Nothing runs
yet and no command is added – this is the pure core `kataster run` will be built on.

- `.claude/orchestrator/types.ts`, `harness/types.ts`: the run and story state, events, gate and step results, the
  harness adapter interface.
- `schemas.ts`: `IMPLEMENT_SCHEMA` and `REVIEW_SCHEMA`, the JSON the LLM steps return.
- `machine.ts`: `transition` – the only place that changes a story's phase; every pair the plan's table does not name
  throws `TransitionError`. `newStory` starts a story from a backlog candidate.
- `decide.ts`: `decideReview` (what follows a review round – the code judges the reviewers' judgement) and
  `stopReason`. A test holds `decideReview` equal to the marathon's `reviewNext` on 14 review rounds.
- The payload ships the new directory; `.claude/tsconfig.json` type-checks it.

**Orchestrator, step 2 of 18 (T02 of `docs/plans/deterministic-orchestrator.md`): configuration and store.** Still no
command – the run's settings and the one place that writes its state.

- `orchestrator/config.ts`: `loadOrchestratorConfig` reads the `orchestrator` block of `project.json` over the plan's
  defaults. An unknown key or a value of the wrong type is an error with its path
  (`orchestrator.limits.maxFixRounds: …`); the result is always complete.
- `orchestrator/store.ts`: `openStore(root, run)` – `read`, `update` (reads, applies, validates with `runStateErrors`
  and writes under the lock, so two processes lose no change), `log`, `writeStep`, `gateLog`. A file that does not
  parse or does not validate is an error and is never overwritten. `takeDriver` makes the process the driver
  (`driver.json`: PID and host); a driver that lives is refused, the claim of a dead one is taken over with a warning.
- `lib/state-file.ts`: the lock and the atomic write moved there from `lib/marathon.ts`, which re-exports them with its
  own `MarathonError` – the marathon behaves as before.
- `protect-files.ts` blocks hand edits under `.claude/state/orchestrator/`; `kataster doctor` reports the errors of
  the `orchestrator` block.

**Orchestrator, step 4 of 18 (T04 of `docs/plans/deterministic-orchestrator.md`): git, worktrees, probe.** Still no
command – a working worktree for a story, and the facts about it, without touching the main checkout.

- `orchestrator/git.ts`: `git(cwd, args)` – an argument list, no shell, a result object (`ok`, `stdout`, `stderr`,
  `code`) instead of an exception.
- `orchestrator/worktree.ts`: `createIntegration` cuts `marathon/<date>` from `origin/<default>` after a fetch (the local
  branch without a remote; a second run of the day is `-2`) into `<parent>/.<repo>-worktrees/<run>/integration`;
  `createStoryWorktree` adds `<run>/<st-nnn>` on the story's branch – a branch without work of its own is brought up to
  the integration branch, one with work is renamed to `kataster/<run>/<branch>`, one another worktree has checked out is
  refused, nothing is deleted; `prepareWorktree` copies `.claude/node_modules/yaml` (a copy, not a link) and
  `worktree.copy`, runs `worktree.setup` and fails on a tree that is not clean afterwards; `markStarted` commits
  `ST-NNN: start` with the story file alone; `removeWorktree` never forces.
- `orchestrator/probe.ts`: `backlog` and `story ST-NNN` print JSON and run in the worktree they describe, so no
  library needs a root parameter. `probeBacklog` and `probeStory` start it.
- `lib/engineering.ts` exports `readyInOrder` and `openDeps`.

**Orchestrator, step 5 of 18 (T05 of `docs/plans/deterministic-orchestrator.md`): gates.** Still no command – the five
checks that decide without a model whether a story's branch moves on.

- `orchestrator/gates.ts`: `runGates` runs `protected-paths`, `committed`, `spec-unchanged`, `criteria` and `verify` in
  that fixed order and stops after the first red one. `protected-paths` comes first on purpose: a changed `verify.ts`
  (or anything else in `.claude/`) is found before any code of the worktree runs. "Base" is the merge base with the
  integration branch, so after a rebase or a merge only the story's own changes count.
- `criteria`: a scenario of a `domain` story without a test names the exact title (`ST-NNN: <scenario>`); a checklist
  item must be ticked and proven by a `test` (`path#title`, the file must be a test file and hold the title), a `file`
  of the story's diff, or – for `chore` and `task` only – a `note`, which the report lists as `unproven`.
- `verify` runs `verify.ts --reuse --json <file>` in its own process group; a timeout or an abort ends the whole group.
  The excerpt for the next prompt is the end of each red step's output, at most 12 000 characters, shared equally;
  the full output is in the gate log.
- Before the gates the generated `BACKLOG.md` and `DONE.md` are put back to the base and committed
  (`ST-NNN: restore the generated backlog`).

**Faster, inside and out.**

- `kataster run` and `kataster run --check` ended up to five seconds late: the grace period for stopping the OpenCode server
  ran on after the server had left. It now ends with the server.
- The test suite of this repository takes about a quarter of the time: a compile cache for the scripts the tests start, the
  scratch projects in memory where there is room, and the tests of `kataster run` in four files that run side by side
  (`test/setup.mjs`). A run no longer leaves its projects in the temp directory.

## 0.14.0 – 2026-12-15

A minor release: the marathon for solo developers – triage, lanes from the spec, batches, the flaky retry and list
prices.

What a real marathon over three stories showed: 15 to 43 million tokens and 40 to 55 minutes per story, a fix pass
for every story, and stories that grew past their scope.

**Triage: a minor is noted, not fixed.** "Every finding is fixed in its story" sent every minor and every question
to a worker, so every story had a fix pass and one of them grew from "load the missing files" to a lock, a
cross-device copy and atomic placement.

- A worker gets blockers, majors, merge blockers and the minors a reviewer marks `fix now` in the severity cell of
  its review file (`minor · fix now`). `marathon-state.ts review` counts the mark from the file, as it counts the
  `merge-blocker: <kind>` tags.
- Every other minor is noted: `review` keeps its text and the run's summary lists it under *Minors noted, not
  fixed*. A question is an open question (product or domain) or a `notes` line. Neither starts a pass.
- The reviewers choose the severity for that: wrong behaviour on some input is at least a major, a question whose
  answer is defensible and needs a code change now is filed as a finding. The merge-blocker rules are unchanged.
- `review --skip` is gone – the mark is the reviewer's, not the orchestrator's. A state with `skip` is still read.
- `/implement` uses the same rule in step 6.

**A story is escalated when the same finding survives its fix pass – not when a re-review finds a new one.** In the
real run a re-review found a new merge blocker of the same kind (`realpath` instead of `resolve`); the story was
escalated at once, although the fix was small and clear.

- In a re-review a reviewer writes `still open` into the row of a finding the fix pass was to fix and did not.
  `marathon-state.ts review` counts the mark; one marked row escalates the story.
- A finding without the mark is new and gets one more pass. A story has two fix passes at most; a round that still
  needs one after them escalates it. `claim --continue` refuses a pass the reviews do not give.
- This replaces "`not accepted` twice": a second `not accepted` for a new gap gets the second pass.

**The lane belongs to the spec.** Which reviewers a story got was picked from its diff – in a marathon by the
orchestrator, which reviewed a catalog task like a command.

- A story's lane is read from its `type` and `risk` (`lib/lane.ts`): **fast** – `chore`/`task` with `risk: low`, no
  review; **light** – `chore`/`task` with any other risk and `domain` with `risk: low`: the code reviewer alone, the
  scenario ↔ test traceability of `check-scenarios.ts` in place of the acceptance tester; **full** – everything
  else, both reviewers. A missing `risk` counts as `medium`; a research-gate label (`security`, `auth`, …) outranks
  `low`. `tech-task` and `spike` stay in the full lane.
- The context pack prints the lane (`## Lane`), `marathon-plan.ts` and `claim` show it, `marathon-state.ts lane
  ST-NNN` names the reviewers to start, and `merge-check` / `result … merged` refuse a merge without the lane's
  reviews – in the light lane also a scenario without its test. The full lane now needs the code reviewer as well.
- A lane only goes up: a worker that finds its change touching authorization, input handling, a migration or
  security headers reports `riskFound`, and `lane` raises the story to the full lane.
- The spec linter warns about a story that is still being written without a `risk`, and about `risk: low` next to a
  gate label. `/review-stories` shows risk and lane when the user approves.
- The diff-picked light lane (acceptance tester only) and `/implement --fast` are gone.

**Batches: one worker for a chain of low-risk stories.** A feature cut into many small stories that depend on each
other paid the fixed cost of a worker, a review and a verify for each of them.

- `marathon-state.ts claim` takes the `ready` fast- and light-lane stories that depend on the claimed story in a
  chain along as a **batch** – at most 4, `start-run --max-batch <n>` (1 turns it off). `marathon-plan.ts` shows
  it. A story in the full lane is always built alone.
- One worker builds the batch on the lead's branch (`worker.ts start|report … --batch`, `implement/BATCH.md`); one
  review file, one verify and one merge for all (`marathon/BATCH.md`). `result … merged` records every story, the
  summary lists each one.
- Each story keeps its trace: tests are titled `ST-NNN: <scenario title>` and commits start with the ID of their
  own story; the report and the merge gate check the scenario ↔ test traceability of every story of the batch.
- A worker may leave the last stories of a batch out (`left` in its report, the stories untouched); `lane` cuts
  the claim to what was built and the rest goes back into the plan.
- For this, a story may become `in-progress` while a dependency is `in-progress` in the same checkout with nothing
  left to build. `done` still needs every dependency `done`.

**verify: a failed test file is retried on its own.** A flaky timing test made each verify two or three full runs
of the suite.

- `verify.ts` runs each failed test file once more, alone. All green → the step is green and the run says
  `flaky: <file>`; red again → red, as before. The suite itself never runs a second time.
- The command for one file is `commands.testFile` in `.claude/project.json` (`"npx vitest run {file}"`), else
  derived from the test command where the tool takes a file (`npm test -- <file>`, `pnpm test <file>`, `vitest`,
  `jest`, `pytest`). Nothing is retried when more than five files failed, when the failed files cannot be read from
  the output, or when there is no such command; a derived retry counts only when its output names the file.
- Flaky files are kept in `last-verify.json` (`flaky`), appear in the worker's report (`verify.flaky`), are logged
  to `docs/stories/metrics/flaky.jsonl` and listed by `story-metrics.ts report` with how often and when last.

**The worker's report is read, not copied.** The orchestrator copied the worker's decisions by hand into the
details file of every merge and every escalation.

- `marathon-state.ts merge-check`, `result` and `escalate` read the worker's decisions from the report
  `worker.ts report` kept – for `escalate` and `result … failed` its open questions as well. A `WORKER` line says
  what was taken. `--details` holds only what the orchestrator adds; an old file that repeats the worker's entries
  still works, nothing is taken twice.
- A fix pass no longer loses what the first pass decided: the kept report carries the decisions, new terms and ADR
  proposals of the story's earlier passes. `merge-check` prints them as `NEW-TERM` and `ADR` lines for the
  bookkeeping after the merge.
- `escalate` after a `blocked` or `returned-to-review` report needs no details file.

**A feature is approved in one call.** 29 stories of one feature meant 29 status calls, 29 backlog renders and, in
a session that asks, 29 confirmations.

- `story-status.ts --feature <slug> ready` moves every story of the feature that is in `ready-for-human-review`
  to `ready` and renders the backlog once. Each story passes the same checks as alone; a refused one stays and is
  named, the others move. `--feature <slug> ready-for-human-review` does the same for the linter gate.
- `--check` changes nothing and lists the stories that would move with type, risk and lane – the table the user
  approves. `/review-stories` asks once.
- Only these two steps take `--feature`: `in-progress` and `done` stay one story at a time.

**Cost is no longer "unknown" for Claude models.** Without `metrics.prices` every cost showed `–`, and a single
token sum hid that most of a 40-million-token story is cache reads.

- The report prices the Claude models from a built-in list (`lib/model-prices.ts`): Fable, Mythos, Opus, Sonnet
  and Haiku with their prices for input, output, cache reads and 5-minute and 1-hour cache writes, as published on
  2026-12-14. `metrics.prices` in `.claude/project.json` still wins, per model. The report names the models it
  priced from the list – it is the API list price, not what a subscription bills.
- `--budget-usd` of a marathon works out of the box for these models.
- Not modelled: fast mode, the Batch API, US-only inference, and the higher rate of Claude Haiku 5.5 for prompts
  over 100,000 tokens (the report warns when it priced that model). A model of another provider, and a version
  that is not in the list, still needs its price in `metrics.prices`.
- The stories, features, session and size tables show `Uncached` (input, cache writes, output) and `Cached` (cache
  reads) tokens in two columns instead of one sum; the run summary's total does the same. `report --json` gains
  `listPriced`, and `meanUncached` / `meanCached` per size.

**Reviewers and the text net.** A control run of 20 cases against `main` showed that reviewers left merge-blocker
findings as minors or questions, which start no fix pass in a marathon.

- A finding of one of the six merge-blocker kinds is never a minor or a question, not even as "hardening"; a question
  with a defensible answer that needs code is a finding marked `fix now` (`code-reviewer`, `acceptance-tester`, both
  harnesses).
- The text net also reads `Remark`, `Note` and `Nit` rows and "looser than the invariant"; it still only warns
  (*Possible merge blockers – please check*). The run's report is `docs/analysis/reviews-kontrolllauf.md`.

**Upgrade.** A `chore` or `task` without `risk` used to run without a review and is now reviewed by the code
reviewer (light lane): set `risk: low` on the ones that should stay fast. `risk: high` still asks for a research
source, so the lane for "reviewed, no research" is `medium` or no `risk` at all. `/implement --fast` is gone – the
lane comes from the story. `kataster upgrade` replaces the `AGENTS.md` block (the "fast lane" remark left it) and
brings `docs/workflow.md` as a new template to compare. For a test runner Kataster cannot derive a one-file command
for, set `commands.testFile` (`"<command> {file}"`) – without it a red test step is not retried.

## 0.13.1 – 2026-12-13

A patch release: a marathon no longer runs the full `verify.ts` again after a merge that changed no code. Nothing to
migrate.

**A marathon verifies the merge only when it changed code.** In a serial run the story branch is cut from the head of
the integration branch, so its merge holds exactly the code the worker verified – yet the full `verify.ts` ran again
after every merge, a third or fourth full run per story.

- `verify.ts --reuse` records the last green run for HEAD without running anything when that run was on committed
  code and nothing but collected metrics and review files changed since (`docs/stories/metrics/`, `docs/reviews/`);
  `--e2e` needs a run that had the browser tests. Otherwise every step runs as before. The record names the run it
  reuses (`reusedFrom`).
- The marathon's integration step runs `verify.ts --reuse`; the merge gate is unchanged.

**Upgrade.** `kataster upgrade`.

## 0.13.0 – 2026-12-08

A minor release with what the first real adopt marathon showed: the plan starts with the domain, a package too large
for one slice is adopted by its concepts, a concept slice can be drafted unattended in Claude Code, and in OpenCode an
agent no longer overrides your `deny`. Nothing to migrate. Concept slices have not run with real agents yet.

**OpenCode: an agent's `allow` no longer beats your `deny`.** OpenCode applies the rules of an agent file after every
config file (measured with `opencode debug agents`, 2.4.1), so an agent such as the `repo-analyst`, which allows the
shell as a whole, ran what the project denied.

- `kataster init` / `upgrade` follow each `allow` (and `ask`) of an OpenCode agent file with the project's rules, cut
  down to what that rule covers (`# from your OpenCode config`). Your `deny` wins again, your `ask` yields only to
  Kataster's own scripts, and the agent's own limits stay – a project rule never opens what the agent closes.
- The OpenCode config is merged before the agent files are written, so they carry the rules this run ends up with.
- `doctor` warns when your OpenCode rules changed since the last upgrade (`kataster upgrade` writes them).
- Not read: the global OpenCode config (`~/.config/opencode/`).

**A package too large for one slice is adopted by its concepts.** In the first real run five apps of a monorepo
(207 to 758 files) were left as *too large for one slice – needs a person to cut the scope*. Most of them are layered
inside (`api/`, `application/`, `domain/`, `infrastructure/`) with one folder per concept in each layer.

- The repository map adds the concepts of every package with more than 200 files to its concept slices
  (`within: <package>`): the first non-technical folder of a path names the concept across the layers, a file straight
  in a technical folder joins the concept its name holds, groups below eight files stay with the package, a concept
  still too large is cut one folder deeper. Fewer than two concepts is no cut.
- The adopt marathon plans these concepts in every repository, after the package, which keeps what no concept took.
- A concept's scope is its files and one import step, without the namesake pass: names like `command` or `dto` are
  shared by the whole package. On the trial repository the plan went from 25 slices and 70 left to 85 and one left.
- A run over a whole large repository is correspondingly long: plan it with `--max-slices`.

**The adopt marathon starts with the domain, not with the infrastructure.** In the first real run the plan put
`eslint-config`, `vitest-config`, `nest-config`, `nest-logging` and a dozen more shared packages before the first app,
because every app depends on them – a run with two slices would have drafted two lint configurations.

- A package that every consumer lists in `devDependencies` only is marked `tooling` in the repository map and left out
  of the plan (`LEFT … tooling`).
- `adopt.skip` in `.claude/project.json` lists package paths, globs or concept names the plan leaves out – for runtime
  infrastructure that no manifest tells apart from a domain library. A wrong entry stops the plan with its value.
- No slice waits for what is left out on purpose, and none of them rides along with a slice.

**A concept slice can be drafted unattended in Claude Code.** In `dontAsk` mode Claude Code refuses every edit below
`.claude/`, allow rules included (tried with 2.1: the Write tool is refused, an allowed script is not). The document of
a concept slice lives in `.claude/rules/<slug>.md`, so the drafter could not fill it.

- `slice-doc.ts <slug> --from <file>` replaces the text of an existing slice document with the file's and keeps its
  `paths:` – the text cannot widen where the document is loaded, and the option creates nothing.
- `adopt-draft.ts start` names the work file for a concept slice (`RULE`); `DRAFT.md` says to fill it there.

**Upgrade.** `kataster upgrade`, then `node .claude/skills/adopt/scripts/repo-map.ts` again so the map gets the
`tooling` mark and the concepts of large packages. The upgrade writes your OpenCode rules into the OpenCode agent files;
an agent file you edited is kept as a conflict and gets none – take the shipped one with `upgrade --force` (your file is
backed up) and carry your change over.

## 0.12.0 – 2026-12-08

A minor release. New: the adopt marathon (experimental – tried in one real run, two slices of a monorepo, see below),
`kataster q`, and `BACKLOG.md` / `DONE.md` instead of one growing backlog. Nothing to migrate. Two behaviour changes:
the agents pin their own model and effort instead of inheriting the session's, and an edited `implement/SKILL.md` or
`marathon/SKILL.md` is a conflict on upgrade (their cases moved into files of their own) – read those two sections.

**Adopt marathon (experimental): several slices drafted without you.** `/adopt` needs you for the whole session of a
slice, because the grilling sits in the middle. Now the two can be taken apart. One real run so far: two package
slices of a monorepo drafted in 23 minutes, twelve answers applied and the dependent slice revised twice. A concept
slice (`.claude/rules/<slug>.md`) has not run unattended yet.

```bash
/adopt --marathon            # drafts up to 4 slices on adopt/<date>; no push, no pull request
/adopt --marathon resume     # go on with a run that was cut off
/adopt answers               # apply your answers, finish the slices, open the pull request
```

- A script orders the slices upstream first from the repository map. Per slice `repo-analyst` subagents file their
  reports and a new agent, `slice-drafter`, writes the draft; every uncertainty becomes a question with evidence,
  options and a recommendation in `docs/domain/adoption/questions-<run>.md`, sorted by how much depends on it.
- You write `ok`, a letter, your own words or `talk` after **Answer:**. `/adopt answers` applies them, has the drafts
  that stood on a changed ID or term revised, asks the rest live, and runs Phases 5 to 7 only for slices with no open
  question. It can run as often as you like.
- A draft writes documentation only – never `target`, no tests, checks or stories – and a script checks that before
  the commit. A failed draft is parked on `adopt/<run>-failed-<slug>`, a revision that cannot be done is set aside
  (`adopt-questions.ts revise-skip`, branch `…-revision`) and its slice stays drafted until a later pass.
- Limits: `--max-slices 4`, `--max-questions 60`, `--max-failures 2`. **No cost or token budget yet.**
- What the code does wrong or untidily (a defect, lint or test gaps, missing encoding) is no longer a question: the
  drafter lists it under *Findings* at the end of the questions document, which needs no answer. In the first real
  run about 15 of 50 questions were of that kind.
- The analysts and the drafter run one plain shell command per call (no `cd … &&`, pipes or `git -C`): the
  permission rules of an unattended run refuse a compound command, and the first run had 31 such refusals.
- A concept that two import steps take past 200 files is planned with one step instead of left to you: through a
  barrel file (`index.ts` re-exporting a package) the second step reached nearly every other concept. The plan says
  *one import step* for such a slice.
- The single-slice `/adopt` works as before.

What you notice without running one:

- `package-doc.ts` and `slice-doc.ts` now say to fill the `[OPEN]` sections *from evidence and the user's answers*
  instead of *during the grilling*.
- `repo-analyst` can write, below `.kataster/adopt/` only.
- `slice.ts --json` no longer cuts a long answer off at 64 KB when its output goes into a pipe.
- `marathon-state.ts start-run` refuses while an adopt run is `running` (not while one waits for answers).

**Upgrade.** Nothing to migrate. An `adopt/SKILL.md` you edited is kept and does not route `--marathon` or `answers`;
an edited `repo-analyst` agent is kept too and cannot file its report. In OpenCode, run `kataster upgrade` after
changing `glossary` (the drafter's write rules name the files; `doctor` does not warn), and note that an agent's `allow`
rules win over a project `deny`. Before an unattended run read *Permissions for an unattended run* in the README,
including what Claude Code's `dontAsk` mode refuses under `.claude/`.

**Concept slices follow more imports.** The import graph behind `slice.ts` missed `./order.js` for a file written as
`order.ts`, `./order` for `order/index.ts` and every alias such as `@/orders/service`, so a scope could come out smaller
than the code. All three are followed now; aliases come from `paths` and `baseUrl` of the nearest `tsconfig.json` or
`jsconfig.json` and the configs it extends by relative path.

**What is finished is not read again.** `BACKLOG.md` listed every story, so it grew with the project and every read paid for
the stories that were long done; each adoption report was one growing file that the next `/adopt` read as "existing docs".
In the project the numbers were measured on (`docs/analysis/kontext-ansatz-b5.md`) `BACKLOG.md` had 3,911 words for 145 stories,
130 of them done, and `adoption-report.md` 29,380.

- `BACKLOG.md` now lists the open stories (every status except `done` and `superseded`, plus *Invalid Status*) – 530 words there.
  The progress line and the counts of every status stay; one line points to the new `DONE.md`, which holds the tables of the
  `done` and `superseded` stories. Both are generated by the same hook and script (`render-backlog.ts`), protected against hand
  edits, never synced with a tracker and listed for formatters (`kataster doctor`).
- `/adopt` writes the report of a slice to `docs/domain/adoption/<YYYY-MM-DD>-<slice>.md` and finds the earlier slices with `ls`
  and the *adopted slices* of the repository map, not by reading their reports.

**Upgrade.** Nothing to migrate. `BACKLOG.md` and `DONE.md` are written with the next story change (or `render-backlog.ts`); until
then the old `BACKLOG.md` stays valid. An existing `docs/domain/adoption-report.md` stays as it is. If a formatter reformats generated
files, `kataster doctor` names `docs/stories/DONE.md` next to `BACKLOG.md`.

**`q` asks the discovery files instead of reading them.** A skill that wanted to know what exists for an idea read
`events.yaml`, the context maps, the gap register, the data model, every ADR and the backlog whole – in the project the
numbers were measured on 136,000 words (about 190,000 tokens) before the first question. `q` answers from the same files
(`docs/analysis/kontext-ansatz-b4.md`); there is no index, every call parses the files again (0.3–0.6 s), so nothing can
go stale. It is read-only.

```bash
node .claude/skills/domain-model/scripts/q.ts <ID>                  # one element, linked elements as "ID – Name"
node .claude/skills/domain-model/scripts/q.ts aggregate AGG-x       # + its commands, events, hotspots, data model block
node .claude/skills/domain-model/scripts/q.ts context BC-x          # aggregates, commands, events, hotspots, context maps
node .claude/skills/domain-model/scripts/q.ts hotspots | term | adr list | adr NNNN | gaps BC-x | stories | conventions | find
node .claude/skills/domain-model/scripts/q.ts feature-pack --find "<words>"   # what /feature and /shape read first
kataster q …                                                        # the same, from a terminal
```

- `feature-pack` is the counterpart of the context pack for `/feature` and `/shape`: the matches, the best three contexts the
  matches point to (the others in one line each) with open hotspots whole, gaps and stories, the ADR list, the glossary terms
  of the words, the research files. No ADR text and no data model; both are one `q` away.
- `--json` prints the data; an unknown ID or section is exit 2 and names the three nearest. `story-context.ts` uses the same
  renderers (`lib/query.ts`, `lib/pack.ts`).
- Skills and agents say it: `feature`, `shape`, `event-storming`, `adopt`, `groom-backlog`, `implement`, `architect`,
  `domain-model`, `user-stories`, and `code-reviewer` / `acceptance-tester` in both harnesses (ADRs, conventions by section).
  `researcher` and `domain-architect` have no shell and stay as they are; giving them one would loosen them.
- Pre-approved like the other read-only scripts: `node .claude/skills/domain-model/scripts/*` in both harnesses. The
  `AGENTS.md` block has one line for it and stays at 350 words by dropping a sentence about package `AGENTS.md` files.

**Upgrade.** Nothing to migrate. The upgrade adds the script, `lib/query.ts` and the `ALLOW` rule (a project `deny` or
`ask` still wins) and replaces the managed skill and agent texts you did not edit; an edited `AGENTS.md` block stays a conflict.

**A story's metrics hold its own work.** Until now every message and every minute outside a phase went to the story that was
marked last. In the project the numbers were measured on (`docs/analysis/kontext-ansatz-b6.md`) that was about 511 million tokens,
41 % of the story totals, that belonged to other stories or to no story. It saves no context; it makes the cost per story reliable.

- A session's work between its phases is the **session's own pot** (`docs/stories/metrics/unassigned.json`), listed per session in
  `report`. What stays on a story is a **worker's** work between its phases – a subagent that marks exactly one story.
- A worker marks `kontext start` as its first action, before it reads the skill (both harnesses).
- New phase `orchestration`: `marathon-state.ts` opens it at `claim` and closes it at `result`, `escalate` and `release`, for the session
  that calls it, so the orchestrator's work on a story is counted for the story. A person in a terminal marks nothing.
- The report names the change: entries recorded before 2026-12-06 stay where they are and are counted in a warning; the *Unassigned* column
  of the story table shows only where there is something to show.
- A marathon budget counts the stories' phases (now with `orchestration`), not the sessions' pots.

**Upgrade.** Nothing to migrate; new entries follow the new rule. The agent files are managed and replaced if you did not edit them.

**The base load is shorter.** Three texts are in every turn of every session: the descriptions of the skills the model can
call, the descriptions of the agents and the managed block in `AGENTS.md`. Together they lose about 710 tokens
(`docs/analysis/kontext-ansatz-b3.md`); no rule is dropped, only the place it is said in.

| Text | Before | After |
|---|---|---|
| 12 skill descriptions (the ones without `disable-model-invocation`) | up to 413 characters | ≤ 160, each still says when to use the skill |
| 7 agent descriptions (both harnesses) | up to 370 characters | ≤ 200 |
| the `AGENTS.md` block | 531 words | 321 (346 with reviews and metrics kept local) |

- In the block, *Worker*, *Marathon*, *Research*, *Reviews* and *Backlog* are one line *Workflows* that points to the skill
  of that name. The skills and the agent files already hold those rules.
- `test/base-load.test.mjs` holds the limits (160 characters, 200 characters, 350 words in both variants of the block) and the
  words a skill description must keep to be found.

**Upgrade.** The descriptions are managed files and are replaced if you did not edit them. An edited `AGENTS.md` block stays
a conflict, as before: `kataster upgrade` says so and keeps yours; the shipped block is the new one.

**`implement` and `marathon` are read in parts.** A worker read all of `implement/SKILL.md` (5,555 words) although
the review, the merge, prototypes and spikes are not its steps, and a marathon orchestrator carried the recovery and
end-of-run text through every turn of every run.
`SKILL.md` now holds the normal path and names the file of a case where the case starts; nothing of the method, the
lanes or the gates changes.

| File | Words | Read by |
|---|---|---|
| `implement/SKILL.md` | 5,555 → 2,245 | everyone: steps 1–4, 6, *When the story is wrong*, and a table of the cases |
| `implement/WORKER.md` | 1,590 | a worker (`--worker`), after `SKILL.md`; was *Worker mode*, 1,953 words |
| `implement/REVIEW.md`, `FINISH.md` | 369, 463 | step 5 (an orchestrator once per run), steps 7–8 (manual mode) |
| `implement/PROTOTYPE.md`, `SPIKE.md`, `FOUNDATION.md` | 232, 138, 243 | `--prototype`, a spike, a foundation story |
| `marathon/SKILL.md` | 3,038 → 2,305 | the orchestrator |
| `marathon/RESUME.md`, `END.md`, `HARNESS.md` | 330, 297, 157 | `resume`, the end of the run, starting a worker |

- A worker reads 3,835 words instead of 5,555; a manual `/implement` in the domain lane 3,077. `story-worker` (both
  harnesses) and the OpenCode command `/implement` name `WORKER.md`.
- `WORKER.md` is the old *Worker mode* with repetitions of the steps taken out; every rule is still there
  (`test/skill-size.test.mjs` checks the rules `AGENTS.md` names). The two limits of the plan (`SKILL.md` 2,000 words,
  one file for a mode 1,200) are 2,245 and 1,590 here: the rest would have been rules.
- The check that no skill line says to commit `docs/reviews/` or `docs/stories/metrics/` without the local case now
  reads every `.md` file of the skills, not only `SKILL.md`.

**Upgrade – read this if you edited `implement/SKILL.md` or `marathon/SKILL.md`.** An edited file is a conflict and
`kataster upgrade` keeps yours; the new files next to it are created. Until you merge, a worker reads the old *Worker
mode* in `SKILL.md` and `WORKER.md` – the same rules twice, so you save nothing and it costs 1,590 words more.
`kataster doctor` now warns about this (*Skill layout of implement/marathon*). Merge your edits into the new files (a
project that changed the commit messages finds them in `SKILL.md`, `FINISH.md`, `WORKER.md`, `REVIEW.md` and
`PROTOTYPE.md` now), or run `kataster upgrade --force` – it writes a backup to `.kataster/backup/` – and make them
again. An unmodified install needs nothing.

**The context pack carries less that is settled and what it promised.** `story-context.ts` (the pack every worker,
`code-reviewer` and `acceptance-tester` reads) changes in four places; nothing else in the workflow moves.

- **Decided hotspots are one line.** An open hotspot stays whole in the YAML block. A hotspot with `status: resolved`
  is listed under *Resolved hotspots (decisions)* as `HS-n – <first sentence of the resolution>` (up to the first
  `. ` or `; `, at most 200 characters), with a pointer to `docs/domain/events.yaml` for the full text.
- **The ADR list leaves out what no longer binds.** One line per ADR (`NNNN Title`, `(proposed)` when it is not
  accepted, `– full text below` when the story names it) behind one `Files: docs/adr/NNNN-*.md` line. A superseded,
  rejected or deprecated ADR is not listed, and the line says how many are left out; one the story names is listed
  and quoted as before.
- **The data model finally arrives.** The filter wanted a `##` heading with the ID in backticks, which only the
  template in `.claude/skills/domain-model/templates/` produced, while the installed `docs/architecture/data-model.md`
  uses `### AGG-… – name` under `## Aggregates`. The pack now takes the block of the story's `aggregate` (of a task
  story: the `AGG-` IDs its text names) from a heading of level 2 to 4 that holds the ID, with or without backticks.
  The template is aligned with the installed one; existing data models of either layout work as they are.
- **New key `glossary` in `.claude/project.json`:** the files that hold the glossary, default `["CONTEXT.md"]` – what
  was read before, so nothing changes until you set it. The pack and `check-language.ts` read every listed file in
  the `**Term**:` format. A project whose `CONTEXT.md` says `Imports: docs/glossary.md` lists both files; before, the
  imported terms were invisible to the pack and the language check.

**Upgrade:** `kataster upgrade` adds `.claude/lib/pack.ts` and updates `story-context.ts`, `config.ts`,
`engineering.ts`, `domain-model/SKILL.md`, its data model template and `implement/SKILL.md`; a file you changed is a
conflict as usual. `project.json` and your docs are not touched and there is nothing to migrate. If `CONTEXT.md`
imports a glossary, `kataster doctor` now warns that `glossary` does not list it – add the key if you want the
imported terms in the pack. Mind the cost: the entries of every term a story uses make the pack longer (about 600
words for a domain story in a project with 230 terms), which the other changes of this entry do not make up for.

**Measured** on a copy of a 145-story project, 64 of them domain stories: the pack is 10 % shorter in words and 15 % in
characters (domain stories: 4,049 → 3,644 words); the hotspot lines save 554 words per domain story, the ADR list 232,
the data model block adds 381. With the glossary of that project listed the pack is 6 % longer in words and as long as
before in characters. `docs/analysis/kontext-ansatz-b1.md` has the method and the numbers.

**Behaviour change:** the agents no longer inherit the model of the session. `story-worker` had `model: inherit`
and so ran on whatever the session ran on; no agent set an effort level, so each ran at the session's. Every
Claude Code agent now pins both. `kataster upgrade` replaces the agent files; a project that edited one gets the usual
conflict and keeps its file.

| Agent | Model | Effort | Before |
|---|---|---|---|
| `story-worker` | `sonnet` | `high` | `inherit`, session's effort |
| `code-reviewer` | `opus` | `high` | `opus`, session's effort |
| `acceptance-tester` | `sonnet` | `high` | `sonnet`, session's effort |
| `domain-architect` | `opus` | `high` | `opus`, session's effort |
| `repo-analyst` | `opus` | `high` | `opus`, session's effort |
| `researcher` | `sonnet` | `medium` | `sonnet`, session's effort |
| `ux-designer` | `sonnet` | `medium` | `sonnet`, session's effort |

- **Why:** a `/marathon` session can now run on Sonnet at `medium` without weakening the worker, and a session on a
  strong model no longer makes the cheap agents expensive. The reasons are in the README (*Models and effort of the
  agents*). No `max`, no `xhigh`.
- **`agents` in `.claude/project.json` overrides `model` and `effort` per agent.** The installer writes the two
  values into the agent's frontmatter and tracks the file as written, so an upgrade reports no conflict.
  `doctor` fails on an invalid entry and warns when `project.json` and an installed agent differ. Nothing else of an
  agent can be set this way.
- **OpenCode agents are unchanged** (the model of the session). A fixed model needs a provider prefix; the README
  shows how to set one in your own `opencode.jsonc`.
- **Marathon:** the docs recommend `claude --model sonnet --effort medium` for the orchestrating session.
  `CLAUDE_CODE_EFFORT_LEVEL` still overrides every agent's effort.

## 0.11.0 – 2026-12-06

A minor release: the run export format is version 2 (#40). A reader of version 1 rejects the new files by their version.

- **The run export carries commits (`kataster.run` version 2).** A `git commit` in a shell call is a `commit` event
  next to the call's `tool` event; with `--repo <dir>` it brings the files of the commit and their diffs from git,
  matched by the printed hash or else by subject and time (also in the reflog, so the commit of the call comes
  before its later squash). Shell commands are cut to `--max-command` characters (default 1000), the body of a
  heredoc first. The ids of other sessions (`ses_…`, a UUID behind `sessionId`/`--resume`, transcript names and the
  sessions of this machine) are redacted. Calls on the harness's private files (`~/.claude`, OpenCode's
  directories) stay in the run without content; `--include-harness-files` exports them. A reader of version 1
  rejects the new file by its version.

## 0.10.1 – 2026-12-05

A patch release: the backlog sync has one name in both harnesses (#38, thanks @itrich).

- **The backlog sync is `/backlog` in both harnesses.** Claude Code names a skill's command after the skill, so
  `/backlog-sync` – the name every hint, guide and error message used – did not exist there. The OpenCode command is
  now `.opencode/commands/backlog.md` too, and all texts say `/backlog`. `upgrade` removes an unmodified
  `.opencode/commands/backlog-sync.md`. Script paths and permissions are unchanged.

## 0.10.0 – 2026-12-05

A minor release that takes five local deviations of a project off its hands (#28). `kataster upgrade` changes two
things by itself: a pnpm or bun project installs the tooling with its own package manager and loses the unmodified
npm lock file, and the first upgrade to this version replaces the `AGENTS.md` block once more, saving the previous one
to `.kataster/backup/`. The new settings keep their previous behaviour by default.

- **The tooling is installed with the project's package manager.** A pnpm project (`stack.packageManager`, else
  `repo.tooling.manager`) runs `pnpm install --dir .claude --ignore-workspace`, a bun project
  `bun install --cwd .claude`; everything else, yarn included, stays on npm. `.claude/package-lock.json` is not
  shipped to a pnpm or bun project, and `upgrade` removes an unmodified one it had installed. The lock file the
  manager writes into `.claude/` is yours to commit. The hints of `init`, `upgrade`, `doctor` and the session start
  name the matching command, and `upgrade` now says when the install failed.
- **The story branch name is configurable.** `repo.storyBranch` in `.claude/project.json` is a template with
  `{story}` – the story's file name in lower case – for example `"feature/{story}"`. `/implement`, the worker mode and
  `/marathon` use it, the context pack names the branch under `## Branch`, and `doctor` fails on an invalid pattern
  (which counts as not set). The default `"{story}"` is the name used so far, so nothing changes by itself. Change it
  between stories: a story in progress is looked for under the new name. `marathon/<date>` stays as it is.
- **Reviews and metrics can stay local.** `artifacts.commitReviews` and `artifacts.commitMetrics` in
  `.claude/project.json` (both `true` by default, so nothing changes by itself) keep `docs/reviews/` and
  `docs/stories/metrics/` out of git: `upgrade` adds the `.gitignore` lines and writes the `AGENTS.md` block to match,
  the skills commit only what git lists, a pull request carries verdict and findings as text, and `doctor` warns about
  a directory that is not ignored or still has tracked files. `init --local-reviews --local-metrics` starts that way.
- **An edit in the `AGENTS.md` block is no longer reverted silently.** The upgrade keeps an edited block and lists it
  as a conflict (`--force` replaces it). **On the first upgrade to this version** the block is replaced as before –
  there is no record yet to tell an edit from the old template – and the previous one is saved to
  `.kataster/backup/<timestamp>/AGENTS.block.md`; compare the two if you had changed it.
- **A conflict says whether it needs a merge.** `upgrade` lists the locally modified files in two groups: first those
  whose shipped version changed since the last upgrade, then the rest.
- **A backlog pull leaves an unchanged story alone.** `backlog-pull` (GitHub and Jira) rewrote every mirrored story,
  turning flow lists into block lists and dropping quotes, even when nothing had changed on either side. Such a story
  now keeps its bytes and is counted as `unchanged`. A story that did change gets only its changed frontmatter keys
  rewritten – quote style, list style, comments, key order and line endings of the rest stay – and `labels` in another
  order are not a change. A newly imported story is written like a hand-written one (`labels: [a, b]`, quoted
  `external.key` and `external.url`).

## 0.9.0 – 2026-12-05

A minor release with one new feature – the run export: one agent session as a redacted JSON file. Nothing changes
for an existing installation; `kataster upgrade` brings the new command.

- **Run export: one agent session as a JSON file.** `kataster export-run --session <id|transcript> --out <file>`
  writes a session of Claude Code or OpenCode – with or without a story – as `kataster.run` (version 1, with a JSON
  schema in `.claude/skills/metrics/schema/run-export.schema.json`): the ordered events (prompt, agent text,
  thinking without its text, tool call with command and cut output, file change as a unified diff, subagent start
  and end, waits) with start and duration, tokens per step and in total, working time apart from the time waiting
  for the user, the models and the harness version. The format knows no consumer. The story metrics' adapters read
  the session – they learned to return what a stream did, not only what it cost; OpenCode sessions are read from the
  storage of 2.2 and later (a session of 1.x is refused with a message).
- **The export is redacted before it is written.** Known secret formats, the value of every `NAME=value`
  assignment, the exporting shell's own secret variables, the session's working directories, home and temp
  directories, user names, e-mail addresses and the session's ids are replaced; `--redact <text>` names what only
  you know. The finished document is then checked once more: a known secret pattern that is still there stops the
  export with exit 1 and no file. Neither step can be turned off. The script
  (`.claude/skills/metrics/export/export-run.ts`) is not pre-approved for the agents – it reads any local session
  and writes to a path of the caller's choice, so an agent is asked before it runs.
- The mini JSON Schema validator moved from `lib/discovery.ts` into `lib/json-schema.ts` and learned `oneOf`.

## 0.8.0 – 2026-11-28

A minor release: the marathon fixes every review finding inside its story, as `/implement` does, and a run leaves no
follow-up stories behind. **Read *Behaviour changes* before you upgrade.**

### Behaviour changes

- **One fix pass gets every finding.** A review round with any finding – blocker, major, minor or question – sends
  the worker one pass with all of them. Two exceptions, counted with the new `marathon-state.ts review … --skip <n>`:
  a minor the reviewer itself marks as not worth fixing (a note `minor skipped: <finding> – <reason>`), and a
  question that is a real product or domain decision (an open question, or an escalation when it blocks the story).
  Before, minors and questions alone went to the merge and ended up in the pull request summary – in one real run
  6 stories left 8 skipped minors and 17 open questions.
- **The orchestrator decides questions with a conservative default.** A reviewer question with a sensible default
  goes into the worker's task as a finding with that default named, and into `decisions` with
  `"by": "orchestrator"`. The worker still decides nothing on its own; it gets decided defaults instead of raw
  questions and reports them as `fixed`, never as `blocked`.
- **No second review for minor fixes.** A pass for minors and decided questions alone ends with `THEN the merge – no
  second review`, and it is the story's only one (`minorPass` on the claim). Blockers, majors and merge blockers keep
  the rule they had: a `not accepted` verdict or a merge blocker sends the reviewer who gave it in again; the loop
  limits (`not accepted` twice, a merge blocker that survives its fix pass) are unchanged.
- **The merge gate checks what is left.** `merge-check` and `result … merged` refuse a merge while the last round's
  findings wait for their fix pass, a `minor skipped` note has no reason, or an open question is `technical` (only
  `domain` or `product` questions stay open – a technical one gets its default).
- **No follow-up stories.** No step of the marathon creates a story. A gap in the feature's story split becomes an
  open question suggesting to widen a story of the same feature that is not built yet.
- **A shorter summary.** *Open questions – your decision* lists only what needs the user; decisions taken with a
  default stay in their own section, one line each, marked when the orchestrator took them.
- **The same rule in `/implement`.** Step 6 fixes every finding in one pass – minors too – and decides a question
  with a defensible default; only a real product or domain decision goes to the developer. The reviewers say
  `no fix – <why>` for a minor that is not worth fixing and give their recommended answer to a question.

## 0.7.1 – 2026-11-27

A patch release with two fixes to `/adopt`'s repository map, found in a brownfield project during `/marathon`.

- **The repository map keeps concept slices adopted by meaning.** A slice marked with `repo-map.ts --adopt-slice
  <name>` whose name matches no generated cluster (`/adopt` names a domain by meaning, the scanner a cluster by file
  stem) was dropped by the next `repo-map.ts` run, and marking it again made `--check` report the map as stale – so
  the `/marathon` merge gate refused every merge. A refresh now keeps an adopted slice the scan no longer produces,
  unchanged and with its `adoptedAt`; the write and `--check` share one carry-over (`refreshRepoMap` in
  `lib/repo.ts`).
- **Git-ignored directories are not scanned.** Build output git ignores (e.g. a `runtime/` directory holding a copy
  of the workspace) no longer adds duplicate packages and cluster files to the map, so `--check` no longer depends
  on what happens to be built locally. One `git ls-files --ignored` call per scan; without git the fixed list of
  build directory names applies as before.

## 0.7.0 – 2026-11-26

A minor release with three new features – story metrics, the worker mode of `/implement` and the marathon run – and a
few changed defaults. **Read *Behaviour changes* before you upgrade from 0.6.x.**

### New

- **Story metrics.** `story-metrics.ts mark <ST-NNN|feature:<slug>> <phase> start|end` marks a phase; `/shape`,
  `/feature`, `/review-stories` and `/implement` mark theirs. Tokens (input, output incl. reasoning, cache
  read/write), model, harness, agent time and user wait time land append-only in `docs/stories/metrics/`, one entry
  per pass, stream and model; tokens outside every phase go to an `unassigned` pot. Claude Code is read from the
  transcripts (with `subagents/`), OpenCode from its database (read-only, `node:sqlite`, child sessions included).
  - `story-metrics.ts report [--story|--feature|--since] [--json]` prices the tokens from `metrics.prices` in
    `.claude/project.json` (no built-in prices – an unpriced model shows `–`), splits a feature's spec cost across
    its stories and compares `size` with the actual cost. `collect --since <ISO time>` finalises every session with a
    marker since then, idle or not.
  - `story-metrics.ts review ST-NNN <agent> --verdict … --blocker … --major … --minor … --question …` records one
    review: who reviewed, the verdict, the findings per severity. `/implement` records its reviews this way.
- **Worker mode for `/implement`.** `/implement --worker ST-NNN --base <branch>` builds one given story for an
  orchestrator, with no auto-pick and no `git pull`: the story branch is cut from `--base`, then context pack, test
  plan, characterization, red → green and `verify.ts` run as in the manual mode. The worker starts no reviews and no
  subagents (enforced by the new `story-worker` agent in both harnesses) and returns a JSON report instead of asking:
  `ready-for-review`, `blocked` or `returned-to-review`. A technical detail the story and the conventions leave open
  is settled with a conservative default and listed under `decisions`; a domain gap is `blocked`, never decided in
  code. `worker.ts start|report` read the facts from git and the last verify run, and `report` refuses a result they
  contradict. The manual mode is unchanged by this.
- **Merge blockers.** Security and data protection (personal data exposed, a missing authorization check,
  injection), a 5xx answer to client input and an inconsistency that breaks a domain rule (a uniqueness that
  normalisation gets around) are never a default, a skipped finding or an open question. Reviewers tag them
  `merge-blocker: <kind>`, and **only the tag blocks**. A text net also finds untagged look-alikes; it never blocks,
  it only lists them (in a marathon: *Possible merge blockers – please check* in the pull request).
- **`/feature` grills input and errors** (accepted values, limits, normalisation, error behaviour per command), and
  the conventions template has a matching *Input and errors* section, including the time zone of "today".
- **Marathon run (experimental, see below).** `/marathon` makes the main session the orchestrator of an unattended
  run in both harnesses: it plans and claims story after story, hands each to a `story-worker`, runs the reviews,
  merges accepted stories into `marathon/<date>`, verifies there and ends with one pull request to the default branch
  (a draft after a red verify) listing the escalations, open questions, defaults to confirm and the stories' metrics.
  You merge. `marathon-plan.ts` plans the next story; `marathon-state.ts` is the only writer of the run's state.

### Marathon is experimental

- **Serial only.** One worker at a time; `--n` other than 1 is refused.
- **The merge-blocker rules have not been through a real run yet** – only the test suite has exercised them.
- **An unattended run needs narrowly scoped permissions.** Set them before you leave a run alone – see
  [README → Permissions for an unattended run](https://github.com/hemi1986/kataster/blob/main/README.md#permissions-for-an-unattended-run). Pattern rules and the
  Kataster hooks are guard rails, not a sandbox.

How a run protects itself:

- **Stops** when nothing is left to plan, a limit (stories, failures in a row) or the optional token/cost budget is
  reached, after the foundation tasks when a different story is next (`--no-gate-foundation` turns that off), or at
  once on a red verify of the integration branch. `/marathon resume` goes on with a run that was cut off, also in the
  other harness.
- **One session at a time.** A lease records the orchestrator and each story's worker; a replaced session is refused
  by the scripts and blocked on every tool call by `marathon-guard.ts`. Scheduling work for later is blocked while a
  run runs. A worker's report is kept, so a resumed run reads it instead of starting another pass.
- **Merge gate.** `result … merged` is checked against git and the last verify run, and refuses a missing acceptance
  (below), a stale repository map and an open tagged merge blocker (`merge-check` refuses it before `git merge`). A
  merge blocker gets one fix pass and the same reviewer again; still there, the story is escalated.

### Behaviour changes – check when you upgrade

- **OpenCode automations are off by default.** `.opencode/opencode.jsonc` ships `"automations": false`, and
  `upgrade` adds it where none of your OpenCode configs sets the key. An automation runs later, outside the session's
  permissions and the Kataster hooks; in a marathon test run an agent whose shell commands were denied used
  `automation.create` to get around them.
  **Migration:** if you use automations, set `"automations": true` – before or after the upgrade; your value is kept.
- **A marathon merges no `domain`, `tech-task` or `spike` story without an accepting `acceptance-tester` review.**
  Only `chore` and `task` take the fast lane. This is a gate of the marathon run; the manual `/implement` has no new
  gate (the acceptance tester's verdict already is the acceptance there).
  **Migration:** none. If a story should skip the acceptance, it has to be a real `chore` or `task`.
- **The reviewers are stricter, in the manual mode too.** A merge blocker is a `blocker` for `code-reviewer` and
  `not accepted` for `acceptance-tester`, even where no rule of the story names it, and `/implement` never skips it.
  **Migration:** none; expect findings (for example a 500 on a malformed body) that used to be remarks.
- **New story field `feature: <slug>`.** `/feature` writes it next to the `feature:<slug>` label; the metrics report
  uses it. The linter now **errors** on more than one `feature:` label and on a field that does not match the label,
  and warns about a label without the field.
  **Migration:** run `npx kataster lint-story`; add `feature: <slug>` to stories that have the label, and keep one
  feature label per story.
- **Detail files instead of heredocs.** The new skills pass JSON to the scripts as files under `.kataster/details/`
  (git-ignored), because Claude Code refuses a heredoc in `dontAsk` mode.
  **Migration:** none from 0.6.3, whose skills used no heredocs. Skills or scripts of your own that call
  `worker.ts` or `marathon-state.ts` should pass `--details <file>`.
- **OpenCode now mirrors Claude Code's allow list – without loosening yours.** The workflow scripts,
  `git status/diff/log` and `gh issue/label` become `shell` allow rules in `opencode.jsonc`. An upgrade never makes
  your permissions weaker:
  - **Your `deny` always wins**, `shell * deny` included.
  - **Your `ask` yields only to Kataster's own scripts** (`node .claude/skills/*/scripts/*`). For `gh issue`,
    `gh label`, `git` and every other command it stays.
  - OpenCode applies the **last** matching rule, so a Kataster rule that would override one of yours is added **in
    front of it**. OpenCode also reads `opencode.json[c]` at the root and in parent directories and the older
    `permission` and `tools` keys *before* the list in `.opencode/opencode.jsonc`; a rule that would override one of
    those is **not added**. The same when such a file cannot be read.
  - `upgrade` lists what it held back, and `kataster doctor` warns for each of your rules that takes a Kataster rule
    out of work and says what follows (for example *the backlog sync will ask for approval*). It also warns when one
    of your rules stands *before* a Kataster rule that overrides it.
  - Your global OpenCode config (`~/.config/opencode`) is not part of the project and is not considered here:
    OpenCode applies the project's rules after it.

  Claude Code gains allow entries for the `metrics` and `marathon` scripts; there your `deny` and `ask` win anyway,
  and they stay as you wrote them.
  **Migration:** nothing is required. Run `npx kataster doctor`; to let a command run that one of your rules holds,
  move the Kataster rule behind yours (or change yours) – the upgrade keeps the order you choose.
- **More hooks, and metrics files to commit.** `.claude/settings.json` and the OpenCode plugin run `metrics.ts`
  (session start and end, shell calls, permission prompts – it adds the caller's session id to the scripts' marker
  commands) and `marathon-guard.ts` (inactive without a run). The workflow skills write
  `docs/stories/metrics/*.json`; commit them. `/implement` and `verify.ts` ignore uncommitted ones.
  Both harnesses check permissions against the rewritten command, so a command that a `deny` or `ask` rule of yours
  matches only as written is **not** rewritten – your rule applies. (If you then approve such an `ask`, that call
  runs without the caller's id: no marathon lease check and no token attribution for it.)
- **Project files are not rewritten.** `docs/workflow.md`, `docs/engineering/conventions.md` and the story README are
  yours. **Migration (optional):** compare them with `templates/` for the new *Input and errors* section and the
  worker/marathon flow.

### Fixes

- **`init` and `upgrade` no longer delete your Claude Code permissions.** A `.claude/settings.json` that is not plain
  JSON – a comment, a trailing comma, a byte order mark – was treated as empty and **overwritten**, with your `deny`,
  `ask`, `allow` and hooks. It is now left untouched; the run says so, `doctor` fails until the file is plain JSON,
  and the next upgrade wires the hooks in. This affects 0.6.3 and earlier: **if you installed or upgraded over such a
  file, compare `.claude/settings.json` with your git history.**
- **The Stop gate no longer loses the first changed file.** `stop-gate.ts`, `characterize.ts` and `affected.ts`
  trimmed the output of `git status --porcelain` before cutting off the status columns, which shifted the path of an
  unstaged file: the Stop gate skipped the first modified file (and ran nothing when it was the only one), and
  `affected.ts` lost every unstaged modification. All three now read `git status --porcelain -z` through
  `changedPaths()` in `lib/git.ts`.
- **`upgrade` keeps your comments in `opencode.jsonc`.** It parsed and re-serialised the file, so every comment and
  your formatting were lost. It now inserts only what is missing and leaves everything else byte for byte. Comments an
  earlier upgrade removed are not restored – take them from git history.
- **No npm warning about the `bin` path** when publishing.

## 0.6.3 – 2026-11-22

Follow-ups from the 0.6.2 upgrade report in #8.

- **`upgrade` keeps deleted files deleted.** A workflow file or docs skeleton file the project deleted is no longer
  re-created; `.claude/install.json` remembers it under `deleted`, and the skeleton files the installer created under
  `seeded`. `upgrade --restore` brings them back. Without `.claude/package-lock.json` the tooling install runs with
  `--no-package-lock`. `doctor` fails when a deleted workflow file is still referenced, e.g. a hook in
  `settings.json`. An installation from before this version counts a missing skeleton file as deleted.
- **Backlog scripts no longer run on `--help`.** `backlog-push`, `backlog-pull`, `backlog-status`, `jira-plan`,
  `jira-record` and `jira-import` print their usage for `--help`/`-h` and reject an unknown argument with exit 2
  before touching the tracker or the mirror.

## 0.6.2 – 2026-11-22

Follow-ups from #8.

- **Language rule for templates (#9).** The installed templates are English and are translated as they are filled.
  What scripts read stays English: frontmatter keys and values, the parsed headings and markers (listed in
  `docs/workflow.md`), Gherkin keywords and IDs. ADRs follow the artifact language.
- **Editorial edits to accepted ADRs (#10).** `protect-files` allows an edit that keeps `status: accepted`, keeps
  the `## Editorial changes` log and adds a dated line to it. A changed decision is still a new ADR.
- **Lint and format configs (#11).** `init` prints the ignore entries Prettier, ESLint and the root `tsconfig.json`
  need for Kataster's files, and `doctor` warns about missing ones. Neither edits a user's config.

## 0.6.1 – 2026-11-22

Fixes from a greenfield trial with German artifacts (#8).

- **The backlog pull keeps every field.** `backlog-pull` rebuilt the frontmatter from a fixed key list and dropped
  `aggregate`, `command`, `ui` and any other key, so domain stories failed the linter after a pull. It also wrote
  defaults such as `context: ""` into stories that never had them. A push followed by a pull now leaves the content
  unchanged.
- **Formatters no longer make the story mirror drift.** The sync compares the parsed frontmatter and the normalized
  body instead of bytes, so a formatter changing quote style or list layout is not a local change. Byte hashes in an
  existing `backlog-sync.json` still match.
- **The story sentence in the artifact language.** The linter accepts the form for `languages.artifacts` (built in:
  `de`, `Als <Rolle> möchte ich <Ziel>, damit <Nutzen>`) and custom regular expressions from
  `stories.sentencePattern`. English stays valid. Section headings, Gherkin keywords and IDs stay English.
- **`bash-guard` checks only the command that runs.** Quoted prose, `echo`/`printf`, commit messages and heredoc
  bodies no longer trigger it; `$(…)`, backticks, `bash -c` and `eval` are still checked, and quoted tokens such as
  `"--prod"` and SQL in a heredoc are now caught.
- **Smaller fixes.** The glossary language check skips `.opencode/` and `.kataster/`. `doctor` lists ADRs whose
  `status` is not in the frontmatter, because `protect-files` cannot protect them. `init` says when `--greenfield` or
  `--brownfield` overrides the detection. `domain-architect` knows it has no shell and leaves formatting to the main
  session.

## 0.6.0 – 2026-11-07

- **Research as evidence.** New read-only `researcher` agent (Claude Code and OpenCode) that searches specs,
  standards and exact-version official documentation and returns structured findings with source, retrieval date,
  tier and confidence – no writes, no shell, no decisions. `/research <question>` runs the workflow directly;
  `/feature --research` forces the step when the trigger list (auth/identity, security, payment, privacy,
  accessibility, performance, new technology) would not catch it.
- **Persisted research files.** Findings live in `docs/research/<topic>.md` with `topic`, `question`, `created`,
  `retrieved`, `expires` and `stack`; the main session writes them verbatim and computes `expires` from
  `research.expiryMonths` (default 12, month-end clamped). `research-check.ts` validates the format and expiry
  (`--topic`, `--referenced`, `--all`, `--json`) and `verify.ts` runs the referenced check as an advisory step.
- **Deterministic research gate.** Stories can cite `sources:` (an `https://…` URL or a local research file). A story
  with `risk: high` or a configured gate label (`security`, `auth`, `payment`, `privacy` by default, matched exactly
  or by prefix) needs at least one resolvable source before `ready-for-human-review`; `lint-story` warns for
  `draft`/`review`, `story-status.ts` and the validation hook block the transition. Existing `ready`/`done` stories
  stay green, and expiry is a warning, never a gate error. `sources` survives the GitHub/Jira backlog round-trip and
  appears in the implementation context pack.
- **Grilling integration.** `grilling`, `feature`, `shape`, `user-stories`, `review-stories` and `implement` cite
  research findings instead of inventing "best practice"; a finding that contradicts the model is a grilling
  question. `shape` adds `## Evidence` to the initiative and uses findings as a cost anchor, never as the estimate.
  The payload ships `templates/docs/research/README.md`, the research skill and template, and the installer allows
  the research scripts.

## 0.5.0 – 2026-11-07

- **Honest aggregate status.** Aggregates in `docs/domain/events.yaml` can be `target` (the default when the field
  is missing), `as-is` (a factual brownfield boundary, with `evidence`) or `unresolved` (the boundary is unclear
  and needs an open hotspot). The validator rejects `as-is` without evidence; the spec linter blocks a story on an
  `unresolved` aggregate from leaving `review`. `/adopt` and `domain-model` prefer `as-is`/`unresolved` over an
  invented aggregate.
- **Gap register.** `docs/domain/gap-register.md` gets one generated row per `as-is`/`unresolved` aggregate,
  linking the aggregate and both context maps. The managed block is refreshed by
  `node .claude/skills/adopt/scripts/gap-register.ts`; decisions live outside it.
- **Slices by concept, not by package.** The repository map marks generic layer packages (`services`,
  `repositories`, `utils`) instead of proposing them as domains, and clusters files by shared concept stems and
  tables. `/adopt` accepts a package path, `--paths`, `--route`, `--table`, `--event`, `--cluster` or a term;
  `slice.ts` resolves the candidate files across layers and the user confirms the scope. A cross-cutting slice
  documents its domain in `.claude/rules/<context>.md` with `paths:`; `<package>/AGENTS.md` stays for real
  domain packages.
- **Characterization tests before test-first.** `characterize.ts --story ST-NNN` (or `--changed`/`--base`) names
  the affected source files and the tests it finds. In the domain lane, an affected path with no test for the
  behaviour about to change gets a characterization test first: current behaviour pinned, green on unchanged code,
  committed separately, then the story tests. A discrepancy is a finding – the story goes back to `review`, never
  the test to the expected value. The fast lane skips this except for an explicit refactoring.
- **As-is and target are separate.** `docs/domain/context-map.md` is the target map; `/adopt` writes only
  `docs/domain/context-map.as-is.md` and links both through the gap register. `/shape` and
  `/improve-codebase-architecture` write the target map; `/bootstrap`, `/feature` and `domain-architect` do the
  same. Existing projects keep their `context-map.md` as the target – no file is moved or renamed.

## 0.4.0 – 2026-11-03

- **Spec-driven instead of corporate roleplay.** The `product-owner`, `requirements-engineer` and `lead-dev`
  subagents are gone (Claude Code and OpenCode). The main session writes stories as a spec engineer with three
  lenses – domain, architecture, testability – instead of handing them to simulated roles. The `ux-designer` stays
  as an on-demand utility for `ui: true` stories and the prototyping phase; it never gates.
- **1-command rule.** One `type: domain` story = one command + its events on one aggregate, at most 4 Gherkin
  scenarios. `aggregate` and `command` are required frontmatter and are cross-checked against
  `docs/domain/events.yaml`; the events must be exactly what the command produces. `type: story` remains valid as a
  legacy alias and is reported as a warning.
- **Deterministic spec linter.** `node .claude/skills/user-stories/scripts/lint-story.ts [ST-NNN|file]` and
  `kataster lint-story` check frontmatter, required fields, referential integrity, `Given/When/Then`, the scenario
  limit and unique titles – no LLM, no tokens. The same rules run in the PostToolUse hook, `story-status.ts` and
  `verify.ts`. Green → `ready-for-human-review`; only the user approves `ready`.
- **Fast lane.** `type: chore` and `type: task` for UI tweaks, refactorings, dependencies and setup.
  `/implement --fast` (or automatic detection) does branch → implement → lint/typecheck/unit tests → pull request,
  without Gherkin matching or formal subagent reviews. `type: tech-task` and `type: spike` keep their behaviour.
- **Reviews report, they do not plan.** `code-reviewer` and `acceptance-tester` no longer create, split or revise
  stories; a finding is fixed in the story or handed back as an open question. Review effort follows the diff, not a
  T-shirt size. `size` is no longer a gate.
- **Installer prunes retired workflow files.** `upgrade` deletes the manifest-tracked files named in `OBSOLETE`
  (the removed agents). Locally modified files are kept and reported; `--force` backs them up first. Optional
  extras and user-added agents are never pruned.

## 0.3.1 – 2026-11-02

- **Optional prototyping, owned by the UX designer.** New `prototype` skill (adapted from Matt Pocock's, MIT) builds
  a throwaway self-contained HTML prototype for one design question: several structurally different UI variants
  (`ui`) or a clickable state model (`logic`). `/feature --prototype[=ui|logic]` – or a proposal from the UX frontier
  during grilling – runs it between grilling and the stories; `/implement --prototype` settles an open UI question
  before the test plan. The verdict goes into the story (`Prototype: …`) and, when it is a recurring rule, into
  `docs/product/ux-guidelines.md` as a G-number. The prototype lives under `docs/prototypes/<slug>/`, is captured on
  a throwaway branch `prototype/<slug>` and is never merged.
- **Credit where the workflow comes from.** `.claude/THIRD_PARTY_NOTICES.md` lists which skills are derived from
  [Matt Pocock's skills](https://github.com/mattpocock/skills) – some adapted, some copied verbatim – and carries his
  MIT license text. The file ships with the payload and lands in every installation; the README has a Credits
  section.

## 0.3.0 – 2026-10-31

- **Removed the optional extras and the vendored `shadcn` skill.** `--with` is gone; the CLI fails with a clear
  message instead of reading the value as a directory. The payload no longer ships third-party content: install a
  UI skill such as shadcn/ui in the project that needs it. An installation made with `--with shadcn` keeps the files
  under `.claude/skills/shadcn/`; `upgrade` leaves them alone and drops the stale `workflow.extras` field from
  `.claude/project.json`.

## 0.2.1 – 2026-10-31

- Releases are published from CI with npm trusted publishing (OIDC): pushing a `v*` tag runs the type check and the
  test suite, verifies that the tag matches `package.json`, and publishes with provenance attestations – no token
  in the repository, no one-time password. `guide/release.md` documents the setup and the manual fallback.
- The repository is maintained in the open: `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue and pull
  request templates, Dependabot for the tooling dependencies and a protected `main` (pull request required, green
  CI, squash only).

## 0.2.0 – 2026-10-31

- **Renamed from La Guardia to Kataster.** The CLI is `npx kataster`, the state directory is `.kataster/`, the
  managed block markers are `kataster:*`, the OpenCode adapter lives in `.opencode/plugins/kataster/`, the env var is
  `KATASTER_NODE` and the default backlog label prefix is `kataster`. `upgrade` migrates an existing installation in
  place (state directory, plugin path, markers in `AGENTS.md`/`CLAUDE.md`, `.gitignore`); `doctor` reports leftovers.
  An existing `.claude/project.json` keeps its own `backlog.labelPrefix`, so labels already in GitHub or Jira stay
  valid – rename them by hand if you want them to follow.

- New `/shape` skill: the step between an idea and `/feature`. It grills a large idea, places it (existing or new
  bounded context, shared library), maps change vs. new work, slices it, and produces a cost range with basis and
  confidence. It creates no stories; the brief lives in `docs/product/initiatives/<slug>.md` and ends with one
  recommendation (go / slice 1 / spike / discover / park / no-go). `--dry-run` writes nothing. A partially adopted
  repository or an analogous service is used as evidence, never as a template.
- `/feature` accepts a reference: `ST-NNN`, `#issue`, a Jira key or URL, or a Jira issue exported through MCP.
  A read-only `feature/scripts/intake.ts` resolves it, finds the linked local story by id or `external`, and returns a
  route – continue a draft, review, implement, treat finished behaviour as a new story, send a bug to a regression
  story, or run the feature pipeline. The ticket is evidence, not a specification: criteria are grilled, the source
  is recorded in the story, and `external` stays owned by the backlog sync.
- Brownfield adoption in slices: `/adopt` now builds a deterministic repository map first
  (`docs/architecture/repo-map.json`/`.md`), then adopts one domain plus at most one shared library per session.
  The map knows packages, internal dependencies, consumers and an adoption ranking.
- Monorepo tooling detection (Nx, Turborepo, Bazel, pnpm/npm/yarn workspaces, Go, Cargo, Gradle, Maven) in
  `.claude/project.json` → `repo.tooling`; commands per package and affected tests use that tool.
- Per-package docs: `<package>/AGENTS.md` (purpose, entities or public API, interfaces, pitfalls, boundaries) plus
  a one-line `<package>/CLAUDE.md` importing it, so Claude Code and OpenCode load them only when working there.
  The root `AGENTS.md` stays free of domain and keeps structure, commands and hard conventions.
- An existing `CLAUDE.md` now gets the `@AGENTS.md` import without losing its house rules; without the import,
  Claude Code would read only the project's own file and never load the workflow instructions.
- Brownfield adoption no longer creates stories by default. It records a gap register in the adoption report;
  `/adopt <scope> --stories` turns the selected gaps into a backlog when the user wants one.
- The installer preserves project hooks under `.claude/hooks/` on upgrade; only its own exact hook commands are
  replaced.
- `verify.ts` warns when the generated repository map is stale.
- Architecture boundaries as data: `docs/architecture/boundaries.yaml` (first matching `from` → `to` rule wins),
  a JS/TS import scanner or a `command` engine for dependency-cruiser, Nx, Bazel, ArchUnit, import-linter, and
  `docs/architecture/boundaries.baseline.json` for baseline/ratchet. `--init` writes a proposal; existing
  violations are frozen; only new ones fail.
- `docs/engineering/checks.yaml` and the `project-check.ts` dispatcher: project-owned checks run at edit time
  (changed file only) and at Stop/CI. Wired once in Claude Code and OpenCode, never per package.
- `rule-doc.ts` scaffolds and validates `.claude/rules/*.md` with `paths:` frontmatter; directory rules stay in
  `<dir>/AGENTS.md` so both harnesses load them on demand.
- Turborepo tool graph: `repo-map.ts` asks `turbo run <task> --dry=json` for the real package/task edges and stores
  them as an optional `toolGraph`; without Turbo it falls back to manifests. `affected.ts` maps changed files (or
  `--base`) to affected packages, follows dependents of shared libraries, and emits the native Turbo/Nx/Bazel/pnpm
  command; `--run` executes it. `/implement` uses it for the fast loop, `verify.ts` remains the full gate.
- Nx and Bazel tool graphs: `nx graph --file=<temp>` is resolved to package names (Nx project names need not match,
  e.g. `billing` vs `@acme/billing`) and kept in `toolGraph.projectNames` so `affected.ts` emits
  `nx run-many -p billing,…`; Bazel packages and edges come from the `deps` attributes in `BUILD`/`BUILD.bazel`,
  so no Bazel server or toolchain is needed. Both stay enrichment: no tool, no graph, manifest fallback.
- Path-scoped rules in both harnesses: `.claude/rules/*.md` stays the single source of truth, Claude Code scopes
  it natively by `paths:`, and the OpenCode plugin calls the new `path-rules.ts` hook whenever a file is read or
  written to attach each matching rule once per session as a keyed instruction entry. The rule body is sent
  without its frontmatter; the scope is stated in the first line.
- Backlog backends: stories can stay local (default), live in GitHub Issues (`gh`) or in Jira (`mcp-atlassian`).
  With a tracker, `docs/stories/` is a synchronized local mirror, `ST-NNN` stays the stable id and the tracker key
  lives in `external`. Only the backlog core syncs; reviews and open questions stay local.
- New `backlog` skill and `/backlog-sync` command: status, pull and push, with conflict detection, backups and a
  three-way sync state. GitHub syncs deterministically; Jira is driven through MCP with plan/record/import scripts.
- `kataster init --backlog local|github|jira`, provider config in `.claude/project.json`, `doctor` checks for `gh`,
  the Jira project and the MCP server.
- Story schema and validator understand `external` and refuse a `ready`/`in-progress`/`done` mirror story without a
  tracker link.

## 0.1.0 – 2026-10-29

First standalone release.

- `kataster init | upgrade | doctor` with stack detection, project profile and idempotent install
- Merges into existing `AGENTS.md`, `.claude/settings.json`, `.opencode/opencode.jsonc` and `.gitignore`
- Greenfield entry point `/bootstrap`: vision grilling → event storming → domain model → architecture → UX →
  foundation stories
- Brownfield entry point `/adopt`: five parallel `repo-analyst` lenses → evidence-based domain draft → grilling →
  gap stories
- `repo-analyst` agent (read-only) for OpenCode and Claude Code
- Project profile `.claude/project.json` replaces hardcoded project assumptions; `verify.ts` runs its commands
- `docs/engineering/conventions.md` replaces the project-specific conventions skill; the original is kept in
  `examples/` as a reference
- Optional `shadcn` skill moved to `extras/` (`--with shadcn`)
- Guardrails generalized: deploy providers, database tools, default branch from the profile
