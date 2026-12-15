# Code review – ST-058: The board's contact sheet shows each shot's keyframe
Base: 71d3af9b · Commits: 8 · Date: 2026-12-15 · Re-review of the fix pass a8e3c703..HEAD

Fix pass checked against round 1:
- **1 (server-error):** fixed. The decode in `release-board.ts:447-453` now answers 400 `malformed address`, and a request test sends `%E0` and checks the 400.
- **2 (docs):** fixed. `RM-ContactSheet` and the `CMD-WriteContactSheet` rule now describe the built tab. The conventions list `board-contact-sheet.ts` as a read model and say the SVG is only the stage's output. G-70 is closed in the same format as the other closed gaps.
- **3 (vacuous test):** fixed. The source-grep is gone. The test now shows that the fixture still has the SVG while `productionDetail` no longer has a `contactSheet` field.
- **4 (wrong prefix):** fixed. The model carries a `scope`, which comes from the new `StoryboardValidationError` or from a parse error naming `storyboard.yaml`. When the project around the storyboard is invalid, the tab says "cannot be checked because the project is not valid". Both scopes are tested in the model and in the tab.
- **8 (layout duplication):** fixed. The model uses `projectPaths(projectDir).storyboard`.
- **5, 6, 7:** were unmarked minors, so they were not meant to be fixed in this pass. They are still open and listed again below, without the `still open` mark.

`StoryboardValidationError` extends `ValidationError` and keeps its `name`, so the CLI's `validate` and every other `instanceof ValidationError` caller behave as before. Story tests: 10/10 green. `check-language`: OK.

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | minor | Privacy (local board) | packages/cli/src/board-contact-sheet.ts:49-52 | The tab still shows the full `message` and all `details` of `validateProject`. Messages such as "timing.json is missing in ${paths.root}" carry the absolute workspace path. The review tab shows only the first line (`board-review.ts:128`). The board is local-only with no public page, so this is not a merge blocker. | Security criterion 4 (judgement: local-only) | Show the first line, as `shotSpans` does, or make the messages relative to the project. Decide once for both tabs. |
| 2 | minor | Duplicated Code | packages/cli/src/board-contact-sheet.ts:41-53; packages/cli/src/board-review.ts:122-130 | Two board adapters each validate the project read-only and return either the resolved shots or an error string, each with its own error shaping. The fix pass added scope detection to only one of them. | Smell: Duplicated Code; codebase-design: locality | A deeper `resolvedShots(projectDir) → { shots } \| { scope, error, details }` used by both tabs. |
| 3 | minor | Domain fit | packages/cli/src/board-contact-sheet.ts:31-36 | A chained shot never gets `assets/keyframes/<shot>.png`. Its start frame is `assets/keyframes/chain/<shot>-start.png` (HS-73), so its card says "no keyframe yet" forever. This matches the story text, but the placeholder promises a keyframe that will never come. | HS-73; glossary **Contact Sheet** ("its keyframe once one exists") | Show the chain start frame when it exists, or make the placeholder say the shot is chained. The main session decides whether this belongs in this story. |
| 4 | minor | Design (fragile seam) | packages/cli/src/board-contact-sheet.ts:51 | The storyboard scope comes from the error class or from `message.includes(storyboardPath)`. The second check matches a substring of the message text, which depends on `readYamlFile` wording its errors with the exact same path string (`project.ts:145,151`). If `projectDir` reaches the model in another form (relative, trailing slash), an unparseable storyboard is reported as a project error. | Smell: Primitive Obsession (meaning carried in a message string) | Let `validateProject` raise `StoryboardValidationError` for the storyboard's load and schema failures too, then drop the substring check. |

ready to merge
Most important: none of the open findings blocks the merge. The round-1 blocker (a 500 on a malformed percent sequence) is fixed and tested. The largest remaining point is that the error text shows absolute paths (finding 1, local board only).
