# Acceptance – ST-084: Add a shot note with numbered marks and changes in the shot modal
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-shot-notes.test.ts` → 9 passed, 0 failed (4 scenario tests + 5 extra); `npm run typecheck` clean; `scripts/generate-schema.ts` rewrites `schema/review-notes.schema.json` unchanged · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Marks are numbered in the order they are drawn | `ST-084: Marks are numbered in the order they are drawn` (tests/board-shot-notes.test.ts) | Yes. Given: the real board handler over a temp copy of demo, shot-004 as an AI clip with a keyframe. When: two pointer drags on the keyframe, typed comments, click on "Add to notes" in the real contact-sheet module. Then: the file has no `video`, one note on shot-004 with marks `{n:1,x:.25,y:.25,r:.1,text:"hand has six fingers"}` and `{n:2,…,"logo is cut off"}` (literals), no `round` (draft), storyboard.yaml byte-identical. It also checks the circle numbers, the reset editor, the listing and the card's draft count. | Pass |
| A prompt edit becomes a change of the note | `ST-084: A prompt edit becomes a change of the note` | Yes. Given: video prompt "slow push in" in the field. When: typed edit, "Add to notes". Then: `change.prompts.video` is "fast whip pan to the left" and there is no keyframe prompt and no model_choice. The storyboard still says "slow push in". The modal shows the old and new text as a diff. | Pass |
| A model outside the catalog is rejected | `ST-084: A model outside the catalog is rejected` | Yes. The request goes to the real route and returns 400 with `fal has no clip model "unknown/model"`. No file exists. Through the modal, the error shows and the mark, its comment, the prompt and the provider/model values all stay. | Pass |
| An empty note is rejected | `ST-084: An empty note is rejected` | Mostly. The modal and the route both refuse with the exact text, and no file is written. The text field keeps its value. The last Then ("the drawn marks are still in the modal") is not asserted here, because this test draws no marks. The scenario is self-contradictory ("without marks" and "drawn marks"). The extra test `refuses marks without a comment…` covers marks staying in the modal. | Pass (remark) |

Traceability: `check-scenarios.ts ST-084` → 4/4 covered.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Texts from the message catalog / two languages | yes (board UI) | New strings in `addStrings` de and en in `contact-sheet.js`. The conventions note there is no message catalog in the board. | OK |
| Every command writes its journal entry | no | conventions.md:62 "There is no event journal". | n/a |
| Lock and atomic write | yes | `withFileLock(lockPath)` plus `writeTextAtomic` and a schema parse before the write. The review lock is shared with render notes. | OK |
| Docs and schema | yes | `docs/board.md` describes shot notes. `schema/review-notes.schema.json` matches the generator output. | OK |
| Existing review view not broken | yes | `reviewable()` keeps a render called `contact-sheet.mp4` out of the review view, so it cannot clobber `contact-sheet.json`. This is tested. `reviewCounts` still counts drafts of both kinds. | OK |
| Usable at design size / fast lists | yes | CSS is added. The canvas is limited to 60vh. Cards get one extra file read per grid load (`shotDraftCounts`). A broken notes file gives no counts instead of an error. | OK (not checked in a browser; none exists for the fake-DOM tests) |
| No personal data in logs | yes | Nothing is logged. | OK |
| Security advisories | no | No dependency change. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| Malformed JSON, `null`, `[]`, a string as body; `text`/`marks`/`change`/`prompts` of the wrong type; mark x > 1; a tenth mark; unknown shot; unknown purpose or key under `change` | Merge blocker class "5xx on client input". The code and the extra test return 400 for each of these (`ValidationError`). | none – holds |
| Provider/model with other case or spaces ("FAL ") | `rule-bypass` class. The catalog check rejects a provider that is not in the catalog, so a variant of the same value is not accepted. | none – holds |
| Note on a shot of another project or `shot-999` | Story: "The shot must be in the resolved storyboard." | none – holds (400 "shot-999 is not in the storyboard") |
| Update or delete of a sent note | Story: "a sent note never changes". | none – holds (tested) |
| Prompt text is stored as typed (not trimmed) and has no length cap, while text and mark comments are trimmed and capped at 4000 | The story trims and caps only "text and every mark comment". | Remark: leave as is. A trimmed prompt would be safer for ST-085, but no rule asks for it. |
| The user clears a prompt in the modal to ask for "no prompt" | None. The change is refused with "prompts.video needs text", and the modal keeps the edits. | Question: is deleting a prompt a valid change? Default: no (refuse, as now). |
| The scenario "An empty note" mentions drawn marks that cannot exist in an empty note | The story's Gherkin | Remark: the story text could be tidied when the user next touches it. It does not change the behaviour. |
| A shot with neither keyframe nor still | Story Context: marks need an image | none – the modal shows "Marks need a keyframe or still"; text and changes still work |
| Draft shot notes are counted by `reviewCounts` next to render drafts | Aggregate rule: a round holds every draft shot note of the contact sheet (ST-085) | none for this story. Sending is ST-085. |

## Verdict
**accepted with remarks**

Gaps: none. Merge blockers: 0.

Remarks (minor): (1) the empty-note scenario's last Then is not asserted in its own test, but another test covers it; (2) change prompts are neither trimmed nor capped.
Question: may a prompt be cleared as a change? Default: refuse, as now.

Findings: blocker 0 · major 0 · minor 2 · question 1 · merge blockers 0
