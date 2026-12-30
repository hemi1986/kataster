# Plan: a folder for finished stories

Status: **accepted by the user on 2026-12-30 with the recommendations of section 6**; A1 to A3 are built, A4 is not planned · base `main` @ `84ad240` (after 0.22.0) · issue #145

A project with 387 stories, 382 of them `done`, cannot find the open ones in `docs/stories/` any more. It must not move the finished files
itself: `storyFiles()` reads one folder, so a moved story disappears from `depends_on`, the scenario checks and the sync.

## 0. Recommendation

1. **Every reader knows both folders**, `docs/stories/` and `docs/stories/done/`. A project without the folder notices nothing.
2. **A script moves the files, when the user wants it.** It moves the backlog of finished stories in one go and is run again now and then.
3. **`upgrade` moves nothing**: it never touches project content (`AGENTS.md`).
4. **Nothing moves by itself at `done`** in the first version. It can follow as A4.
5. **The sync still compares every story.** Its crash is fixed (#146).

## 1. The rule

- `docs/stories/done/` holds stories with a status in `FINISHED_STATUSES`: `done` and `superseded`, the same two as `DONE.md`.
- **The status decides, never the folder.** A finished story in `docs/stories/` is normal: it has not been moved yet. An open story in
  `done/` is misplaced: a warning that names the script, no error, because a pull may reopen a story in the tracker.
- The file name does not change, so the ID, the title of the tests and `storyBranch` (it takes the file name) stay.
- One ID in both folders is the error that exists today (`ID … is used more than once`).
- `BACKLOG.md`, `DONE.md`, `OPEN_QUESTIONS.md`, `superseded-scenarios.json` and `metrics/` stay where they are.

## 2. What reads a story by its path

The rule for paths gets one place in `lib/discovery.ts`, as `adrPathsIn` is for the ADRs: which path is a story file, and which is the file
of a given ID. Today it is written out in each of these:

| Place | Today | Without the change |
|---|---|---|
| `lib/discovery.ts` `storyFiles` | reads one folder | archived stories are gone everywhere; `nextStoryId` could give an ID a second time |
| `lib/discovery.ts` `renderTables` | links to the bare file name | dead links in `DONE.md` |
| `lib/worker.ts` `locateStory` | one folder, `git ls-tree` not recursive | an archived story is not found |
| `lib/engineering.ts` `headStatus` | reads the current path at `HEAD` | a story that was moved and not committed counts as new, so `done is final` is not checked |
| `orchestrator/gates.ts` `STORY_FILE`, `storyFileAt` | pattern for one folder | a builder can change an archived story and `spec-unchanged` stays green |
| `orchestrator/proposals.ts` `isProposed` | own pattern | the change is not set aside |
| `orchestrator/scheduler.ts` `STORY_ID`, `touchDeviations` | own patterns | a proposal is not matched to its story |
| `orchestrator/worktree.ts` `markStarted` | own pattern | none for an open story; uses the shared rule |

The gates are the ones to be careful with: they fail silently. `orchestrator/` may import the facts of a worktree only through `probe.ts` (E9).
The path rule must therefore be a pure function in a file without a root of its own, not an import of `lib/discovery.ts`.

No change needed: `hooks/validate-docs.ts`, `lint-story.ts`, `q` and the context pack go through `storyFiles` or `story.path`; `writeStory` keeps the path of an
existing story; `NEVER_DRAFTED` covers the subfolder. The OpenCode `edit` rule `docs/stories/*` of the slice drafter covers it as well: `*` matches a `/` there.

## 3. The script

`.claude/skills/user-stories/scripts/archive-stories.ts [--write]`, without `--write` it only lists.

- Moves every finished story to `done/` and an open one in `done/` back, then renders `BACKLOG.md` and `DONE.md`.
- **Links.** Relative links in a moved file get one level more (`../adr/…` → `../../adr/…`). Links from other documents to the moved file are
  rewritten too, in Markdown files below `docs/` only. What it cannot resolve it names and leaves alone.
- **Refuses** while a marathon, an adopt run or a run of `kataster staffellauf` is open, when a target file exists, and when `docs/stories/` has uncommitted
  story changes: a move and an edit in one commit hide each other in the diff.
- **Commits nothing.** The directory is pre-approved, so it prints the `git` commands. One commit with only the move keeps `git log --follow` working.
- **With a tracker:** `storyHash` covers the text, not the path. A move alone is no change; a rewritten link is, and the script says for which stories
  a push is due.

## 4. Where it is told

- `user-stories/SKILL.md` and `templates/docs/stories/README.md`: the folder and the script, one line each. Never create a story in `done/`.
- `groom-backlog/SKILL.md`: propose the script when many finished stories lie in `docs/stories/`.
- `guide/concepts.md`, `templates/docs/workflow.md`, `README.md`, `CHANGELOG.md`, and the rule in `AGENTS.md`.

No `kataster` command in the first version: the script is enough, and a command needs a German name and a place in the help.

## 5. What is not done, and why

- **Skipping `done` in `status` and `pull`**, as the issue suggests. A finished issue that was reopened or edited in the tracker would go unnoticed. The
  crash behind the wish is gone with #146. If the time of a sync becomes a problem, that is measured first.
- **Folders per year or feature.** `DONE.md` and `q stories --feature` answer that.
- **A setting for the folder's name.** Every reader would need the profile.

## 6. Decisions of the user (2026-12-30)

1. **`superseded` moves too.** The folder then matches `DONE.md`, and the name `done/` is slightly wrong. The issue asks for `done` only.
2. **Files move by script only.** The issue asks for the automatic move at `done`; A4 follows only if it is missed.

## 7. Tasks

- [x] **A1** – the path rule in one place, all readers of section 2 on it, the warning. Tests: a dependency on, a scenario of and a `q` for an archived story;
  the next ID; the links of `DONE.md`; `spec-unchanged` red and a proposal set aside for a changed archived story; no difference without the folder
- [x] **A2** – `archive-stories.ts` with links, refusals and dry run. Tests: both directions, links in and out, each refusal, the sync state after a move
- [x] **A3** – skills, templates and docs; answer in #145
- [ ] **A4** – *not now, only if the user asks for it:* the move at `done`. `story-status.ts … done` moves the file, so `/implement`, the marathon and `books()` of the orchestrator share it.
  To settle first: `/implement` sets `done` on the story branch, and each of the three commits must take both the old and the new path

A1 and A2 go into one release: a folder nobody can fill is of no use, and a script without the readers does damage.
