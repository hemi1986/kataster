# Acceptance – ST-084: Add a shot note with numbered marks and changes in the shot modal
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-shot-notes.test.ts` → 9 passed, 0 failed (4 are the ST-084 scenarios). Neighbours `board-review`, `board-contact-sheet`, `board-shot-detail`, `review-characterization`, `schema` → 46 passed. · Preview: none

Traceability: `check-scenarios.ts ST-084` → 4/4 scenarios covered.

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Marks are numbered in the order they are drawn | `tests/board-shot-notes.test.ts` | Yes. Given: the real modal of shot-004 over the board handler. When: two pointer drags on the keyframe, comments typed, "Add to notes" clicked (real UI path, real HTTP handler). Then: the file holds one draft note with marks `{n:1, x:.25, y:.25, r:.1, text:"hand has six fingers"}` and `{n:2, … "logo is cut off"}` as literals. `round` is absent, so it is a draft. `storyboard.yaml` is byte-identical. Also checks the circle numbers, the draft list and the card's draft count. | pass |
| A prompt edit becomes a change of the note | same | Yes. Given: video prompt field holds "slow push in". When: the field is edited and added. Then: the note has `change.prompts.video` = "fast whip pan to the left" and no `keyframe` or `model_choice`. The storyboard still says "slow push in". The draft diff shows both texts. | pass |
| A model outside the catalog is rejected | same | Yes. Both paths: the API (400, message contains `fal has no clip model "unknown/model"`, no file) and the modal (error shown, no file). Mark, comment, prompt, provider and model are all still set. | pass |
| An empty note is rejected | same | Mostly. Blank text through the modal and an empty body through the API give the exact message, and no file is written. The Then "the drawn marks are still in the modal" is vacuous here, because the Given draws no marks. The preservation is covered by the separate test "refuses marks without a comment and keeps the drawn marks" (not title-bound). | pass (remark) |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size (1440 px, G1) | yes | The notes panel is a single column below the picture, with no horizontal layout. No browser run (no preview). CSS reviewed only. | OK (not visually verified) |
| Lists fast with realistic data | yes | Card drafts come from one file read per sheet load. Shots are at most a few dozen and notes are few. | OK |
| Command writes its journal entry | no | The conventions say "There is no event journal". Notes are state in `contact-sheet.json`. | n/a |
| Texts from the message catalogs | yes | New UI strings are in the `de` and `en` catalogs of `contact-sheet.js`. Server messages are English, as the scenarios require. | OK |
| No personal data in logs | yes | No logging added. | OK |
| Lock and atomic write | yes | Under `review/.notes.lock`, written with `writeTextAtomic`, validated by `ShotNotesSchema` before the write. | OK |
| Docs | yes | `docs/board.md` updated. The generated `schema/review-notes.schema.json` is updated, and the schema test passes. | OK |
| Security advisories | n/a | No dependency change. | n/a |

## Merge-blocker probes
- Malformed JSON, `null`, `[]` and `"add"` bodies, wrong types (`text` number, `marks` non-array or `[null]`, `prompts.video` 7 or null, `change` a string) all end in `ValidationError`, which the board answers with 400. The test covers the body shapes and the prompt type. The rest I verified by reading `board-shot-notes.ts`.
- Tenth mark, fractions outside 0–1, `r` of 0, and an unknown shot are all 400. The shot comes from a regex path segment and is only compared with the storyboard's ids. It never reaches a path or a query, so there is no injection or traversal.
- Provider and model are matched through `modelPickProblem` against the catalog. Other case or padded spaces do not match and are rejected. `SHOT-004` is not a shot and is rejected. `__proto__` as a purpose or prompt kind is rejected.
- Authorization: the route sits behind the board's existing same-origin and host guard, like the render-note route. No new role exists in this product.
- A render named `contact-sheet.mp4` is kept out of the review view. This closes a rule-bypass between the two note files, and it is tested.
- No merge blockers found.

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| A prompt change identical to the storyboard's prompt through the API (the UI sends only differences) | No rule. The note is harmless. | no fix – the UI cannot produce it, and the agent finds no diff. |
| A prompt change with no length cap (text and comments are capped at 4000, prompts are not) | The story's Input names the 4000 cap for text and mark comments only. | no fix – prompts are not note text. The body-size limit of the board applies. |
| Marks through the API on a shot with no keyframe or still (the UI hides the drawing tool then) | No rule. | no fix – a mark of fractions is still valid data. |
| Closing the modal (Esc, backdrop, "Close") drops unsaved marks and typed text without asking. `data-edited` is set but nothing reads it. | G9 for refresh only; no rule for the modal. | question – recommend: leave as is for now. The refresh guard covers Refresh, and this is a UX decision for the user. |
| Notes of a shot that later disappears from the storyboard stay in the file, and no modal can show them | No rule. | question – recommend: ST-085 decides when it sends them (a round of a missing shot). |
| Concurrent edits from two tabs | Under the lock, each write re-reads the file, so no change is lost. | covered |
| German UI | Catalog has `de` strings for every new text. | covered |
| Marks on a clip frame | Out of scope. | n/a |

## Remarks
- The "An empty note is rejected" scenario's last Then (marks still in the modal) cannot hold when no marks exist. The related behavior is tested outside the ST-084 titles. The wording could be tightened in the story, so no fix – the behavior is covered and correct.

## Verdict
**accepted with remarks**

Findings: blocker 0 · major 0 · minor 1 (empty-note scenario's last Then is vacuous) · question 2 (unsaved edits on close; notes of a vanished shot) · merge blockers 0.
