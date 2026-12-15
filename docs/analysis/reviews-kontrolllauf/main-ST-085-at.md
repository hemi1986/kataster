# Acceptance – ST-085: Send the contact sheet's shot notes to the agent as one round
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-shot-round.test.ts` → 6 passed, 0 failed (3 story tests + 3 extra); `npx tsc --noEmit` clean; review/round/contact-sheet filter over the suite → 90 passed · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Every draft shot note goes into one round | `ST-085: Every draft shot note goes into one round` (tests/board-shot-round.test.ts) | Given: rounds 1 and 2 are written as files, drafts on shot-004 and shot-009 added through the real notes route. When: the click on the tab's "Send to agent (2 notes)" button, which posts to the real board handler. Then: `003.json` is compared literally (round 3, `source: contact-sheet`, no `video`, both notes with shot, section and image). Both notes in `contact-sheet.json` carry round 3. Also checked: a sent note cannot change, the open round shows in the tab, the `status` `Review:` line, `validate-file`, and the replies shown once answered. | pass |
| A note with marks gets an annotated copy of its keyframe | `ST-085: A note with marks gets an annotated copy of its keyframe` (same file; skipped without ffmpeg, which is present) | Given: a draft on shot-004 with two marks and a real keyframe PNG. When: the click on send. Then: the round folder holds exactly `shot-004-<id>.png`. The pixels are decoded and checked: ring colour at the radius, keyframe grey untouched at the centre, and the digit glyphs 1 and 2 pixel by pixel. The original keyframe is unchanged. The `marks` and `annotated` entries in the round are checked literally. | pass |
| Nothing to send | `ST-085: Nothing to send` (same file) | Given: no drafts. When: the click, plus a direct POST to `/contact-sheet/send`. Then: the message "No draft notes to send." is shown (and returned as a 400), `review/rounds` does not exist, and the button is disabled, also after a reload. | pass |

Extra tests, beyond the story: a sent note stays out of the next round; a draft whose shot left the storyboard is refused with no round written; marks on a shot with no picture are refused with no round written; `ReviewRoundSchema` accepts a round without `video` only with `source: contact-sheet`.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Round numbering shared with render rounds, lock | yes | `nextRoundNumber(loadRounds)` under `withFileLock(lockPath)`; round 3 after 1 and 2 in the test | OK |
| Schema: no `video` only with `source: contact-sheet`; `validate-file` | yes | `ShotRoundSchema` is strict; `RenderRoundSchema` requires `video`; test "accepts a round without a video only from the contact sheet"; `validateChangedFile` returns 'review round' | OK |
| Sent notes never change | yes | The update is refused with "this note was sent in round 3 and cannot change" | OK |
| Failure leaves no half-written round | yes | The annotated folder is removed on every error before the round file is written; tested for a missing shot and a missing picture | OK |
| `status` shows the open round as a `Review:` line | yes | `openRoundSummaries` is asserted in the test and handles a round without `video` | OK |
| Texts, German and English | yes | `sheetSend`, `sheetConfirmSend`, `sheetRounds` and the rest are in both the `de` and `en` catalogs of contact-sheet.js; `review.js` got `contactSheetRound` in both | OK |
| Server message in English | yes | "No draft notes to send." is the text the story prescribes | OK |
| Untrusted input, 5xx | yes | The send route reads no body, so malformed JSON cannot hurt it. Missing shots, pictures or ffmpeg failures become `ValidationError` (400). `annotated` is built from a shot id that was first looked up in the storyboard and a note id from the board-written file. No personal data is logged. | OK |
| Project design size / list speed | yes | One extra read of the rounds per contact-sheet request. A project has a handful of rounds. | OK |
| Journal entry per command | n/a | The existing `submitRound` writes none either; nothing in the story asks for it | OK |
| Architecture docs | partly | `docs/architecture/data-model.md` does not describe the contact-sheet round or the shot notes file. ST-084 did not add them either, and the rules are in `events.yaml`. | no fix – same debt as ST-084; the data model is as-is and not touched per story |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| A double click on send, or two tabs sending at once | yes: the invariant "a note is sent in exactly one round" is served by the lock; the second send finds no drafts and answers "No draft notes to send." | no fix – the button is disabled while the request runs, and the lock covers two tabs |
| More than 9 marks (the digit font covers 1–9) | yes: `MAX_SHOT_MARKS = 9` in the schema | no fix – bounded by the schema |
| Keyframe exists but ffmpeg is missing | no | no fix – refused with "the marks on <shot> cannot be drawn: …", no round written |
| The shot's picture changed after the note was drawn | HS-26 applies to renders; the story records the image's modified time | no fix – `image.modified` is the answer; the board does not yet mark a stale note |
| A round file of the contact sheet is broken | yes: "an unreadable round counts as open" (invariant, still a gap in the register) | no fix – the tab shows `roundsError`; the code gap stays in the register |
| Notes on a shot with only a `change` (no text, no marks) in the round | story: each note with its `change` | covered by the test (the shot-009 note) |
| The agent role or another role sends | single-user board, no roles beyond the user | no fix – no other role exists |
| Sent notes of an old round when the storyboard has since changed | not in the story | no fix – the round is frozen with the shot id and section |

Merge blockers: none. Tried and found clean: the send route with a missing, empty or malformed body (no body is read); a note whose shot left the storyboard (400, no folder left behind); a note whose id contains path characters (the board generates ids, and a hand-edited file would already mean file-write access).

## Verdict
accepted

Findings: blocker 0 · major 0 · minor 1 (architecture data model does not list the contact-sheet round – no fix, as with ST-084) · question 0. Merge blockers: 0.
