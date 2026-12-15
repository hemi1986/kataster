# Acceptance – ST-084: Add a shot note with numbered marks and changes in the shot modal
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-shot-notes.test.ts` → 9 passed, 0 failed; full suite `npx vitest run` → 1425 passed, 2 skipped (pre-existing), 0 failed; `tsc --noEmit` clean · Preview: none

Traceability: `check-scenarios.ts ST-084` → 4/4 scenarios covered.

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Marks are numbered in the order they are drawn | `ST-084: Marks are numbered in the order they are drawn` (tests/board-shot-notes.test.ts) | Given: real board handler over a copy of projects/demo, shot-004 as `ai-clip` with a keyframe. When: two drags on the canvas, typed comments, click on "Add to notes" (the module's real entry point, with real HTTP handler behind a fake DOM). Then: the file has no `video`, one note on shot-004 with marks `{n:1,…,"hand has six fingers"}` and `{n:2,…,"logo is cut off"}` (literal x, y, r values), no `round` (draft), storyboard.yaml byte-identical, the editor is empty again, the card shows 1 draft. | pass |
| A prompt edit becomes a change of the note | `ST-084: A prompt edit becomes a change of the note` | Given: the video prompt field holds "slow push in". When: field edited, click on "Add to notes". Then: the note has `change.prompts.video = "fast whip pan to the left"` and no other change; storyboard still says "slow push in"; the modal shows old and new text as a diff. | pass |
| A model outside the catalog is rejected | `ST-084: A model outside the catalog is rejected` | Given/When: the note arrives at the real route with `model_choice.clip` fal / `unknown/model` → 400, the message contains `fal has no clip model "unknown/model"`, no file. Also through the modal: marks, comment, prompt and the provider/model fields keep their values and the error is shown. Then lines all asserted. | pass |
| An empty note is rejected | `ST-084: An empty note is rejected` | Whitespace-only note, no marks, no change → error text equals "Write a note, draw a mark, or change the prompt or model." in the modal and in the 400 of the route; no file; the typed text stays. The story's "drawn marks are still in the modal" is asserted for the sibling case "marks without a comment" (extra test), not in this scenario's test, because with a mark drawn the note is not empty. | pass |

Extra tests (not scenarios, all pass): marks without comment, change/delete of a draft and a refused change of a sent note, tenth mark, mark outside the picture, unknown shot, non-object/malformed bodies → 400, renumbering after a mark is removed, a render named like the shot-notes file.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Input rules of the story (trim, 1–4000, max 9 marks, shot in the storyboard, model in the catalog) | yes | `board-shot-notes.ts` `checkText`, `checkMarks`, `knownShot`, `modelPickProblem`; schema repeats the limits (`ShotNoteSchema`, `ShotMarkSchema`); tests above | OK |
| Authorization / injection | yes | The route is the board's existing local route behind the board handler's host/origin checks; the project slug goes through `workspaceDir`; the shot is checked against the resolved storyboard; the note id is only compared, never used in a path; the front end writes all user text with `text:` (no `innerHTML` of data); the `style` of a circle uses only numbers the server has validated as fractions | OK |
| Crash on malformed input | yes | Malformed JSON, `null`, `[]`, `"add"`, a prompt of the wrong type, a mark outside 0–1 → 400 (tested); `marks: [null]`, `change: []`, `id` of a wrong type fall into the same `ValidationError` paths | OK |
| Concurrency | yes | Read-modify-write under the shared `review/.notes.lock`; atomic write | OK |
| Sent note never changes | yes | `round !== undefined` → refused, tested | OK |
| Texts from the message catalog (de/en) | yes | New strings in both `de` and `en` in `contact-sheet.js`; server messages are English like the other board errors | OK |
| Usable at the design size / list speed | yes | Shot modal only; the card gets one extra read of one small JSON file per grid load, empty on a missing or broken file | OK |
| Journal entry per command | n/a | The conventions state there is no event journal in this codebase (`Commands and events`) | n/a |
| No personal data in logs | yes | Nothing is logged | OK |
| Schema contract | yes | `schema/review-notes.schema.json` regenerated; `ReviewNotesSchema` is a union, so `reviewCounts` and the render view still read both file kinds; a render named `contact-sheet.mp4` is excluded from review | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| Prompt change is stored untrimmed and without a length cap (only "needs text"); the story's 1–4000 rule names text and mark comments only | No – the story says "Text and every mark comment"; the storyboard schema has no prompt limit either | no fix – a prompt is the user's own text and the request body is bounded by the board's body reader; revisit with ST-085 when the agent applies it |
| The user clears a prompt field to empty and adds the note | No | no fix – refused with "prompts.video needs text"; clearing a prompt through a note is not a use case of the story |
| A shot without a keyframe or still (placeholder, motion, footage) | Story: marks sit on "keyframe or still" | no fix – the modal says "Marks need a keyframe or still"; text and changes still work |
| Shot disappears from the storyboard after a note was written | Story: shot must be in the storyboard at adding | no fix – existing notes stay in the file; the question belongs to sending (ST-085) |
| Sent shot note in the modal | Story: a sent note never changes | no fix – shown with "sent in round N", no edit/delete buttons; the server refuses too |
| Notes file broken (hand-edited) | – | no fix – `notesError` is shown in the modal, the card count falls back to none; the next write is refused until the file is repaired |
| Other language | – | no fix – de and en strings both present |

No merge blockers found.

## Verdict
**accepted**

Findings: blocker 0 · major 0 · minor 0 (the edge cases above are all `no fix`, listed as remarks without need to change) · question 0 · merge blockers 0
