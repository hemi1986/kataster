# Acceptance – ST-132: A Short opener is checked by validation
Date: 2026-12-15 · Tests run: `npx vitest run tests/short-opener.test.ts` → 5 passed, 0 failed; `npx vitest run -t "ST-132"` → 4 passed · Preview: none (no UI)

Traceability: `check-scenarios.ts ST-132` → 4/4 scenarios covered. `npm run schema` regenerates `schema/storyboard.schema.json` without a diff, so the JSON Schema is in sync.

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A marked shot on its hook line validates | `ST-132: A marked shot on its hook line validates` (tests/short-opener.test.ts) | Given: timing with line "l24" ("It works on my machine"), shot "shot-012" with `shortOpener`, start on l24, default cut, text equal to the line. When: `resolveStoryboard`, the one function `validateProject` calls and the one other storyboard tests use. Then: three shots resolve without an error. The test also covers a word-anchor start, a run of words with different case and parentheses, and KineticLyrics. | pass |
| An opener that starts on a section is refused | `ST-132: An opener that starts on a section is refused` | Start is section "chorus_1". Asserts the full message, `...without an offset; its start is section chorus_1 start.`, which contains the scenario's text. It also covers a line anchor with an offset and with the edge `end`. | pass |
| An opener that does not show its hook line is refused | `ST-132: An opener that does not show its hook line is refused` | Text "Everything is fine" gives the full message with the hook line in quotes. Missing text gives "its text is missing."; reordered words under KineticLyrics are refused. | pass |
| An opener that fades in is refused | `ST-132: An opener that fades in is refused` | A dissolve of 0.5 s gives exactly `...must start with a hard cut; its transition is dissolve.` | pass |
| (unit case from the Context) Post-credits scene | `a line of the post-credits scene is no opener` | A line at 12 s with `songSeconds: 11` gives the message from the story. The test is not titled `ST-132:`, which the story allows ("a unit case"). | pass |

Remark, no fix: the tests call `resolveStoryboard` and not `validateProject` ("the stage runner validates the project"). Other storyboard tests (continuity, prodkit, episode) do the same. The post-credits check depends on `songSeconds` being passed by `packages/cli/src/validate.ts:153`, and no test covers that wiring. I read the wiring and it is correct.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size / list speed | no (no UI; one O(words) check per marked shot) | – | n/a |
| Journal entry | no. `validate` records nothing on failure, per EVT-StoryboardValidated, and the success path is unchanged. | events.yaml | OK |
| Texts from message catalogs | The messages are validation errors, which the story fixes literally. Other `ValidationError`s in `timing.ts` are inline too. | `timing.ts:755-780` | OK |
| No personal data in logs | The messages name only the shot id, the lyric line and the anchor. | – | OK |
| Schema contract (`npm run schema`) | applies | `shortOpener` is in `ShotSchema` and in `schema/storyboard.schema.json`; regeneration gives no diff | OK |
| "A shot without the mark is checked as before" | applies | `if (!shot.shortOpener) return;`; the existing suite is untouched | OK |
| Input robustness (merge blockers) | applies | A non-boolean `shortOpener` is rejected by zod. An unknown line id gives `Unknown lyric line` (ValidationError). A missing text gives "missing". A cue-edge line anchor and a beat or time start take the "without an offset" refusal. I found no 5xx or crash path. | OK |
| Security / privacy / authorization | no new command, query or output channel | – | OK |
| Domain model docs | the rules are already in events.yaml and data-model.md | – | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| A single-word text is a substring of a hook-line word ("machin" or "wor"). `wordMatches` treats a token longer than 2 characters as "contains". | The story says "compared as highlights are", so the check follows the rule. | no fix – the story names the highlight rule on purpose, and the renderer shares it. |
| The text is longer than the hook line ("It works on my machine today") → refused. | Yes: a run must be a part of the line. | OK, no action. |
| A hard cut with a duration over 0 ("a cut of 0.5 s") | Yes: the story requires cut with duration 0. The message deviates slightly from `its transition is <type>`: it says "a cut of 0.5 s". | no fix – the text is clearer, and no scenario fixes it. |
| An opener whose word anchor points at a later word of the line (`word l24[3] start`) is accepted, and the text must still be the line or a run of its words. | Yes: the story allows a word start without an offset. | no fix – by the story. |
| The first shot of a video as an opener (no previous shot to blend) | Not a rule. `cut` is the default, so it validates. | no fix – correct. |
| An episode (a line of a script) | The story concerns a music video. The check also runs for an episode's lines. | no fix – harmless, the same hook-line semantics. |
| The count of openers (three, on different lines) | Out of scope, ST-133. | – |

No merge blockers.

## Verdict
accepted

Counts: blocker 0, major 0, minor 1 (no test of the `validate.ts` `songSeconds` wiring – no fix), question 0 · merge blockers 0
