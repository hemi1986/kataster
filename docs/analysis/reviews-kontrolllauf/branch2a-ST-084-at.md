# Acceptance – ST-084: Add a shot note with numbered marks and changes in the shot modal
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-shot-notes.test.ts` → 9 passed, 0 failed · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Marks are numbered in the order they are drawn | `ST-084: Marks are numbered in the order they are drawn` (tests/board-shot-notes.test.ts) | Yes. The modal of shot-004 opens through the real board handler. Two drags are made on the canvas, and the comments are typed into the mark fields. "Add to notes" is clicked. The file holds one draft note with marks 1 and 2 (literal x, y, r and texts). `round` is absent and `video` is absent. storyboard.yaml is byte-identical. The card draft count is 1. | passed |
| A prompt edit becomes a change of the note | `ST-084: A prompt edit becomes a change of the note` | Yes. The start value "slow push in" is asserted. The edit goes through the modal field. The note has change.prompts.video with the literal text, and no keyframe or model_choice. storyboard.yaml still says "slow push in". The draft diff is shown. | passed |
| A model outside the catalog is rejected | `ST-084: A model outside the catalog is rejected` | Yes. The API answer is a 400 containing `fal has no clip model "unknown/model"`, and no file is written. The same happens through the modal: the error is shown, no file exists, and the mark, mark text, prompt, provider and model values are still there. The error text is the `modelPickProblem` text with a prefix, so the test uses `toContain`. | passed |
| An empty note is rejected | `ST-084: An empty note is rejected` | Yes. A whitespace-only note is rejected with the exact message, both in the modal and through the API (`toBe`). No file is written. The text field keeps its value. The scenario also says "the drawn marks are still in the modal"; the separate test "refuses marks without a comment…" covers that for the refused-mark case. | passed |

Traceability: `check-scenarios.ts` → 4/4 scenarios covered.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size / UI | yes | Modal panel with a canvas, mark fields, model dropdowns and a draft diff. The tests use a fake DOM, so there is no pixel check. Pointer events cover mouse and touch. | OK |
| Lists fast with realistic data | yes | Notes are read from one small file, and the card draft count comes from one read. | OK |
| Every command writes its journal entry | no | conventions.md line 62: "There is no event journal". | n/a |
| Texts from the message catalogs | yes | `addStrings` de and en are complete for the new texts. The server-side messages are English, as for render notes. | OK |
| No personal data in logs | yes | Nothing is logged. | OK |
| Input handling / no 5xx on client input | yes | A provider name such as `constructor` or `__proto__` gives a 500 (see edge cases). | **not OK** |
| Authorization | yes | The route sits behind the board handler's existing host and origin checks, like the render-note routes. | OK |
| Security advisories | n/a | No dependency was changed. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| `POST …/contact-sheet/shot-004/notes` with `{"action":"add","change":{"model_choice":{"clip":{"provider":"constructor","model":"x"}}}}`. The same happens with `__proto__`, `toString` and `hasOwnProperty`. `modelPickProblem` does `catalog.purposes[purpose][provider] ?? []` and then `.map`. The lookup returns an inherited function or object, so a `TypeError` is thrown. It is not a `ValidationError`, so the board answers 500 (release-board.ts:574). I reproduced the `TypeError` directly against `modelPickProblem`. Story: "A model must be in the catalog of ST-079". | Yes: a 5xx on input a client can send. | **merge-blocker: server-error** – fix now. Conservative fix: in `checkChange`, reject (the existing `ValidationError` path) any provider that is not an own key of `catalog.purposes[purpose]`, or have `modelPickProblem` use `Object.hasOwn`. Add a test with a provider such as `constructor`. |
| `reviewCounts().drafts` (board-review.ts) now includes shot drafts from contact-sheet.json. The production overview's "review drafts" count therefore rises with shot notes, which the review view cannot send until ST-085. | No rule. | question – default: accept as it is. Shot drafts are drafts of the same project review, and ST-085 sends them. |
| A prompt change has no length limit, while note text and mark comments have 4000. | Story limits only text and mark comments. | question – default: leave it. |
| A note on a shot that left the storyboard can still be deleted, but not changed. | Consistent with "Changing and deleting a draft shot note work as for render notes". | none |
| A shot without a keyframe or still shows "Marks need a keyframe or still"; the API still accepts marks. | The story places marks on the keyframe or still. | question – default: leave it. |

## Verdict: not accepted
The four scenarios have real tests and all pass. One merge blocker remains: a malformed model pick makes the API answer 500 (merge-blocker: server-error).

Findings: blocker 1 (merge-blocker: server-error), major 0, minor 0, question 3. Merge blockers: 1.
