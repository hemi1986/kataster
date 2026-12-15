# Acceptance – ST-085: Send the contact sheet's shot notes to the agent as one round
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-shot-round.test.ts` → 6 passed, 0 failed, 0 skipped (ffmpeg present); plus `tests/board-review.test.ts`, `tests/schema.test.ts`, `tests/board-shot-detail.test.ts`, `tests/board-shot-notes.test.ts` → 42 passed in total; `tsc --noEmit` clean · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Every draft shot note goes into one round | `ST-085: Every draft shot note goes into one round` (tests/board-shot-round.test.ts) | Given: real board handler over a temp copy of demo, render rounds 001/002 written, notes added on shot-004 and shot-009 through the real notes route. When: click on the tab's "Send to agent (2 notes)" button (the page module, a fake document, real HTTP handler). Then: 003.json with literal `round: 3`, `source: 'contact-sheet'`, no `video`, both notes with shots, section, image and modified time; both notes in contact-sheet.json carry `round` 3 (literals). Also checked: a sent note refuses an update, open round in the tab with the command, `status` line, `validate-file`, and the replies shown once answered. | pass |
| A note with marks gets an annotated copy of its keyframe | `ST-085: A note with marks gets an annotated copy of its keyframe` (same file) | Given: a note with two marks on shot-004, whose keyframe is a grey 200×100 PNG. When: the same click. Then: the round folder holds only the copy, with a decoded size of 200×100, ring pixels in the mark colour, the grey kept at the circle centre and elsewhere, and the digit pixels of "1" and "2" in the badge (the glyph tables are shared with the implementation, but ring and badge positions are asserted pixel by pixel). The original keyframe is byte-identical. | pass |
| Nothing to send | `ST-085: Nothing to send` (same file) | Given: no notes. Button reads "Send to agent (0 notes)" and is disabled. When: click, and a direct POST to the route. Then: "No draft notes to send." in the page and as the 400 body, no `review/rounds` folder, button still disabled, also after a reload. | pass |

Traceability: `check-scenarios.ts ST-085` → 3/3 scenarios covered. Extra tests cover the next round skipping sent notes, a draft whose shot left the storyboard, marks without a picture, and the schema rule (video only with `source: contact-sheet`).

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Story context rules: round number shared with render rounds, `source: contact-sheet`, no `video`, per note shot/section/marks/change/image+modified | yes | `board-shot-round.ts`, `ShotRoundSchema`; scenario 1 test | OK |
| `ReviewRoundSchema` accepts a round without `video` only with `source: contact-sheet`; `validate-file` checks it | yes | schema test (5 cases: missing source, `source: render`, contact-sheet with video, marks without annotated copy); `validateChangedFile` returns "review round"; `schema/review-round.schema.json` regenerated | OK |
| Sent notes never change; one lock around the send | yes | `withFileLock(lockPath)` around read, round write and notes write; the update refusal is asserted | OK |
| `status` lists the round as a `Review:` line | yes | `openRoundSummaries` asserted: "round 3 open: 2 note(s) on the contact sheet → …" | OK |
| Tab shows the open round and its replies once answered | yes | asserted after reload before and after the replies file | OK |
| Failed send leaves no round and no stray folder | yes | tests for a missing shot and for marks without a picture; folder removed on error | OK |
| Journal entry | no | the project has no event journal ("There is no event journal", conventions: Commands and events) | n/a |
| Texts / language | yes | the board's inline English and German strings, as the other tab modules (conventions: UI and texts) | OK |
| No personal data in logs | yes | the send writes no log; error messages go through `cardError` (paths made relative) | OK |
| Types, lint | yes | `tsc --noEmit` clean | OK |
| Design size / lists with realistic data | yes | at most one round file and 9 marks per note; the list is plain DOM, no heavy work per request except one `shotCard` per draft | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| Malformed JSON, `null`, wrong type as the body of `POST …/contact-sheet/send` | The route ignores the body; every body gives the same result as `{}`. No 5xx. | none |
| Shot id with path characters in a note (`../x`) | The shot must exist in the storyboard, otherwise 400, so the id never reaches a file name. | none |
| Two sends at the same time | Lock `review/.notes.lock` serialises them; the second finds no drafts and gets "No draft notes to send." (AGG-ProjectReview: unique, ascending round numbers) | none |
| A draft note whose shot has left the storyboard blocks every send; the tab has no card, so no way to delete the note | Invariant "a round holds every draft shot note of the contact sheet"; the refusal is asserted by a test. The story names no way out. | question: should the tab offer to discard such a note, or should the send skip it and say so? (a developer decision; the current rejection breaks no rule) |
| Keyframe replaced between drawing the marks and sending | The round records the picture's modified time, so the agent can see it. Marks refer to relative positions. | question (none needed for now) |
| Round sent with 9 marks | `MAX_SHOT_MARKS = 9` matches the digit font (1–9). | none |
| Contact sheet round next to a broken round file | `shotRounds` returns the error to the tab; a send then fails with the existing read error (same as render rounds). | none |
| The marks test uses `it.skipIf(!ffmpeg)`, so a machine without ffmpeg skips the scenario silently | – | remark (minor): ffmpeg is a project prerequisite and was present here; the scenario ran |

## Verdict
accepted with remarks

Findings: 0 blocker, 0 major, 1 minor (silent skip without ffmpeg), 1 question (draft on a removed shot blocks the send) · merge blockers: 0
