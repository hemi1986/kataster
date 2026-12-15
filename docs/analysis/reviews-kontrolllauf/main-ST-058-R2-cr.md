# Code review – ST-058: The board's contact sheet shows each shot's keyframe
Base: 71d3af9b · Commits: 9 (fix pass a8e3c703..HEAD: 6) · Date: 2026-12-15 · Round 2

## Round 1, re-checked against the fix pass

| R1 # | Was | Status | Evidence |
|---|---|---|---|
| 1 | blocker, merge-blocker: server-error | **fixed** | `release-board.ts:447-453` catches the `URIError` from `decodeURIComponent` and answers 400 `{ error: 'malformed address' }`. This is the only `decodeURIComponent` in the handler. The 400 comes before the `trustedWrite` check, which is harmless because nothing is written. Pinned by `tests/board-contact-sheet.test.ts` "answers a malformed address with a 400" (`%E0`). The tag is removed. |
| 2 | major, docs | **fixed** | The `RM-ContactSheet` as-is now names `contactSheet()` and the tab. The `CMD-WriteContactSheet` rule says the SVG is only the stage's output. Conventions list `board-contact-sheet.ts` as a read model and no longer call the SVG a derived document a view relies on. G-70 is closed in the same format as G-5 and G-17, and the removed `board-production.ts:314` evidence is gone. |
| 3 | major, test quality | **fixed** | The source grep is gone. The test now asserts the precondition (the demo still has `review/contact-sheet.svg`) and then that `productionDetail` has no `contactSheet`, so the assertion would fail on the base. |
| 4 | minor, UI text | **fixed** (see new finding 1) | `scope: 'storyboard' \| 'project'` with a neutral `sheetUnchecked` text in de and en. A budget mismatch is tested end to end and in the tab. |
| 5 | minor, privacy (local) | **open** | Not addressed, and no decision is recorded. Carried over as finding 2. |
| 6 | minor, duplicated code | **open** | Not addressed. The two adapters have drifted further apart (only the contact sheet has `scope`). Carried over as finding 3. |
| 7 | minor, domain fit | **open** | Not addressed, and no decision is recorded. Carried over as finding 4, now a question with a recommendation. |
| 8 | minor, duplicated layout | **fixed** | `projectPaths(projectDir).storyboard` (`board-contact-sheet.ts:39`). |

Checks: `npx vitest run tests/board-contact-sheet.test.ts` → 10 passed. `check-language.ts` → OK.
`StoryboardValidationError extends ValidationError` keeps `name` and `instanceof ValidationError`, so the CLI's error
printer (`utils.ts:7`) and the board's 400 mapping (`release-board.ts:547`) behave as before.

## Findings

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | minor | Design / test quality | packages/cli/src/board-contact-sheet.ts:51 | The scope is decided partly by `message.includes(storyboardPath)`, a string match on the error text from `readYamlFile` ("Invalid YAML in <path>", "Invalid <path>"). The result silently depends on that wording and on `projectPaths` producing the same string as `loadProject`. No test covers this branch: an unparsable `storyboard.yaml` should give `scope: 'storyboard'`. | Smell: implicit coupling to message text; tdd: an untested branch | Either have `validateProject` raise `StoryboardValidationError` when it loads `storyboard.yaml`, as it already does around `resolveStoryboard`, and drop the string match. Or at least add a test that writes broken YAML and expects `scope: 'storyboard'`. |
| 2 | minor | Privacy (local board) | packages/cli/src/board-contact-sheet.ts:52; packages/cli/src/board/contact-sheet.js:49 | Carried over from R1-5. The tab shows the full `validateProject` message, including the absolute workspace path, for example "timing.json is missing in /…/projects/x" or "Invalid YAML in /…/storyboard.yaml". The review tab shows only the first line (`board-review.ts:128`). It is local only with no public page, so this is not a merge blocker. | Security criterion 4 (judgement: local only) | Recommended: make the path relative to the project (`relative(projectDir, …)`) or show the first line, the same way the review tab does. One decision for both tabs. |
| 3 | minor | Duplicated Code | packages/cli/src/board-contact-sheet.ts:43-53; packages/cli/src/board-review.ts:122-130 | Carried over from R1-6. There are still two board adapters doing "validate the project read-only, then take the resolved shots or an error". They now shape the error differently: one has `scope` and all details, the other the first line only. | Smell: Duplicated Code / Divergent Change; codebase-design: locality | One deeper read, for example `resolvedShots(projectDir) → { shots, durationSeconds } \| { scope, error, details }`, used by both tabs. This also settles finding 2 in one place. If it is deferred, write `no fix – <why>` here. |
| 4 | question | Domain fit | packages/cli/src/board-contact-sheet.ts:31-35 | Carried over from R1-7. A chained shot never gets `assets/keyframes/<shot>.png`. Its start frame is `assets/keyframes/chain/<shot>-start.png` (`queue.ts:380`, HS-73). So its card says "no keyframe yet" forever, which contradicts the glossary's "its keyframe once one exists". | HS-73; glossary **Contact Sheet** | Recommended: in `keyframe()`, fall back to `assets/keyframes/chain/<shot>-start.png` when the plain keyframe is missing. It is a few lines plus one test, and the path stays under the validated shot id. The alternative is a placeholder that says the shot is chained. |

ready to merge
Most important: the round-1 merge blocker is fixed. A malformed percent sequence now gets a 400 and is pinned by a test. The largest open item is the string-matched error scope (finding 1).
