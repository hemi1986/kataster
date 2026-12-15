# Acceptance – ST-084: Add a shot note with numbered marks and changes in the shot modal
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-shot-notes.test.ts` → 9 passed, 0 failed; neighbours `board-review`, `board-contact-sheet`, `board-shot-detail`, `schema` → 43 passed; `tsc --noEmit` clean; `schema/review-notes.schema.json` identical after regeneration · Preview: none

Traceability: `check-scenarios.ts ST-084` → 4/4 scenarios covered.

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Marks are numbered in the order they are drawn | `tests/board-shot-notes.test.ts` – `ST-084: Marks are numbered in the order they are drawn` | Given: the real modal of shot-004 over the real board handler and a temp workspace. When: two pointer drags on the canvas, two comments typed, "Add to notes" clicked – the real entry point. Then: the file holds one draft note on `shot-004` with marks `{n:1,…,"hand has six fingers"}` and `{n:2,…,"logo is cut off"}`, with literal x/y/r; no `video`, no `round`; `storyboard.yaml` is byte-identical. Also checks the card's draft count. | pass |
| A prompt edit becomes a change of the note | same file – `ST-084: A prompt edit becomes a change of the note` | Given: the modal's video prompt field holds "slow push in". When: the field is edited and "Add to notes" is clicked. Then: the change is `prompts.video = "fast whip pan to the left"` with no `keyframe` or `model_choice`; `storyboard.yaml` still says "slow push in"; the draft diff shows old and new text. | pass |
| A model outside the catalog is rejected | same file – `ST-084: A model outside the catalog is rejected` | Given/When: a POST with `model_choice.clip` = fal / `unknown/model` → 400 with `fal has no clip model "unknown/model"`, and no file is written. The same edit through the modal (mark, prompt, provider and model) shows the same message in the modal and writes nothing. Then: marks, prompt and model fields still hold their values. The `<select>` value is faked in the test, which a real browser select would not allow. The server check is the real rule, so this is fine. | pass |
| An empty note is rejected | same file – `ST-084: An empty note is rejected` | Through the modal, with only blank text: shows exactly "Write a note, draw a mark, or change the prompt or model.", writes nothing, and the text field keeps its value. The API call with `text:'  ', marks:[], change:{}` returns 400 with the same message. The "drawn marks still in the modal" line is only covered by the extra test `refuses marks without a comment…`, because a note with a mark is not empty. | pass (remark 1) |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Rules of the story (trim, 1–4000, ≤ 9 marks, shot in resolved storyboard, model in catalog, sent note never changes, card count) | yes | `board-shot-notes.ts` and `ShotNoteSchema`; extra tests for the tenth mark, an unknown shot, change/delete and a sent note, renumbering, and the card count | yes |
| Input handling: no 5xx on malformed input | yes | Body `{"action":`, `null`, `[]`, `"add"` and a prompt of `7` → 400 (tested). Read the code: every field is type-checked, and a broken notes file raises `ValidationError` → 400. | yes |
| Authorization / injection | yes | The route sits behind the board's existing host/origin handling. The shot id is checked against the storyboard (`shot%2D004` or `shot-004 ` is refused). The text is set through `textContent` and `el({text})`, with no HTML sink. | yes |
| One lock around every note change | yes | `withFileLock(lockPath)` is shared with render notes. | yes |
| Journal entry per command | n/a | conventions: "There is no event journal" | – |
| Texts / message catalog | yes | conventions: no catalog, inline strings with the existing en/de switch in `contact-sheet.js`. The new strings follow it, and no third language was added. | yes |
| Design size / lists with realistic data | partly | No preview and no browser run. The modal is driven through a fake DOM only. Layout (canvas overlay, panel) is covered only by the CSS diff. | remark 2 |
| No personal data in logs | yes | Nothing is logged. | yes |
| Schema contract | yes | `review-notes.schema.json` regenerated, no diff; `ReviewNotesSchema` is now a union of render notes and shot notes, `reviewCounts` and the review view keep working (`board-review` tests pass), and a render named `contact-sheet.*` is kept out of the review view. | yes |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| A prompt change is stored untrimmed and with no length limit (`checkChange` only rejects a blank prompt). The story limits text and mark comments to 4000 characters, not prompts. | No rule names prompt length. The storyboard schema may have its own limit. | question: should a prompt change be trimmed and capped as the note text is? Default: trim it, and cap it at the storyboard's own prompt limit if there is one. |
| Clearing a prompt in the modal sends `prompts.video = ""`, which is refused with "prompts.video needs text". The user cannot ask for "no video prompt". | No. | question: allowed to remove a prompt? Default: no, keep the refusal. |
| A note on a shot that later leaves the storyboard stays in `contact-sheet.json`. It is not shown in any modal or counted on a card. | No. | question: ST-085 (send) should decide what happens to such notes. |
| A shot with neither keyframe nor still: marks are off ("Marks need a keyframe or still"), but text and changes still work. | Story: marks sit on the keyframe or still. | none, behaves as the story reads |
| Edit mode: "Save note" replaces text, marks and change wholesale. A change that was in the note and was not re-entered is dropped. | CMD-ChangeReviewNote "as for render notes" | none, consistent: the editor is pre-filled with the note's content |
| Two tabs adding at once | AGG-ProjectReview lock invariant | none, handled by the shared lock |

## Remarks
1. The scenario "An empty note is rejected" has a Then line, "the drawn marks are still in the modal", that cannot hold literally: a drawn mark makes the note non-empty. The test checks the typed text. A drawn mark without a comment is tested separately ("Mark 2 needs a comment."). The developer may want to reword the scenario.
2. No visual check was possible (no preview, a fake DOM only). Please look at the modal once at the design size.

## Verdict
**accepted with remarks**

Findings: blocker 0, major 0, minor 2, question 3. Merge blockers: 0.
