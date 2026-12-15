# Acceptance – ST-098: The post-credits track follows the song, as loud as the song
Date: 2026-12-15 · Tests run: `npx vitest run tests/post-credits-track.test.ts` → 5 passed, 0 failed; regression `tests/episode-track.test.ts tests/meme-voice-track.test.ts tests/timing.test.ts tests/timing-characterization.test.ts` → 30 passed; `tsc --noEmit` clean · Preview: none

Traceability: `check-scenarios.ts ST-098` → 4/4 scenarios covered.

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| The scene's track follows the song | `tests/post-credits-track.test.ts` | Given: a real 180 s song WAV and `timing.json`, a scene whose takes are registered with matching text hashes. When: `postCreditsTrack(projectDir)`, the stage's command function. Then: the `after` section starts at 180 and the effective timing's duration and last section end at 180 + the probed track length (5 s). `timing.json` is compared byte for byte with its content before the build. All three Then lines are asserted with literals. | pass |
| The track is as loud as the song | same | Given: a song generated and measured at -9 LUFS (the test asserts this too). When: the real build. Then: the track's LUFS is within 1 of -9, and its true peak is below `render.true_peak_dbtp` read from the defaults, not recomputed. | pass |
| A track over 30 seconds stops the pipeline | same | Given: 20 s of pause plus a 14 s take, which makes 34 s. When: the real build. Then: it throws a `ValidationError` with "lasts 34.000 s … at most 30 s", and neither `post-credits.wav`, the stems folder nor `timing.post-credits.json` exists. | pass |
| A speaking character gets a stem for lip-sync | same | Given: a scene with a spoken line by "mila" and a knock. When: the real build. Then: `stems/post-credits/mila.wav` exists, has the track's length, carries audible speech (above -40 LUFS), and the placed line is 2–5 s. The sfx get no stem. | pass |

An extra test covers an older scene whose track must stay out of the effective timing.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Design size / lists with realistic data | no | `ui: false`, a CLI command | n/a |
| Every command writes its journal entry | no | The conventions say "There is no event journal"; the build writes `timing.post-credits.json` and the effective timing atomically (`writeJsonAtomic`). | n/a |
| Texts from the message catalogs | no | The CLI messages are plain English in code, like `episode-track`. | OK |
| No personal data in logs | yes | The summary line logs only paths, durations and LUFS. | OK |
| Deterministic, no speech recognition | yes | `mixScriptTrack` is shared with `episode-track`, and the 11 episode-track tests still pass after the refactor. | OK |
| The song's files are untouched | yes | The test compares `timing.json` byte for byte. The WAV is only read. | OK |
| The stage is wired | yes | `post-credits-track` is registered in `state.ts`, and the CLI command is in `index.ts`. The runtime skill is ST-101's scope, not this story's. | OK |
| Security advisories | n/a | No dependency change. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| A scene with only pauses or only a silent take: the loudness is not measurable, so the track is written silent and unlevelled. It logs "silent" and builds no stems. | Not a rule. The code handles it without a crash. | no fix – harmless, and it is already logged as "silent". |
| Dynamic speech at a loud song (-9 LUFS): the limiter caps the true peak, so the 4-pass levelling may stay more than 1 LU under the target. The test uses steady tones (low crest factor), and nothing checks the result afterwards. | The invariant "levelled to the song's integrated loudness" and the story's "within 1 LU". | Question, recommend: warn in the summary, naming the track's LUFS and the song's, when the difference is over 1 LU. This is a remark, not a blocker. |
| Exactly 30.000 s is accepted, and 30.0000000001 s is too, because the tolerance is 1e-9. | The rule is "at most 30 seconds". | no fix – consistent with the meme rule. |
| A speaker who left the scene: the stems folder is cleared before each build, so no stale stem stays. | Matches "apart from the song's stems". | no fix – already handled. |
| A hand-edited or corrupt `timing.post-credits.json` makes every `loadProject` of this project throw a schema error. | No rule. | no fix – an internal derived file that the next build rewrites. |
| A script change without a rebuild: the effective timing falls back to the song alone, and a test covers it. | ADR 0063: "a track of an older scene is no part of the video until it is built again". | no fix – covered. |
| Another language or role: the CLI is run by the stage runner, takes no untrusted input beyond the validated script, and speaker ids pass `isScriptId` (and the bible once style-character has started), so no path traversal through `<speaker>.wav`. | n/a | no fix. |

No merge blockers found. I tried malformed script input only through the code path, because the speaker, the set and the line ids all pass `validateScript` before anything is written.

## Verdict
**accepted with remarks** – one remark: the 1 LU levelling miss goes unreported (see the edge cases).

Findings: blocker 0, major 0, minor 1, question 1 (the same loudness item: the remark and the question are one case, counted once as a question and once as a minor remark). Merge blockers: 0.
