# Acceptance – ST-098: The post-credits track follows the song, as loud as the song
Date: 2026-12-15 · Tests run: `npx vitest run tests/post-credits-track.test.ts` → 5 passed, 0 failed (4 scenario tests plus 1 extra); `check-scenarios.ts ST-098` → 4/4 covered; `tsc --noEmit` clean · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| The scene's track follows the song | `ST-098: The scene's track follows the song` (tests/post-credits-track.test.ts) | Given: a 180 s song, analysed `timing.json`, a scene with current imported takes (2 s + 3 s). When: `postCreditsTrack(projectDir)`, the command's own entry point. Then: the first scene section starts at 180 in the effective timing, which comes from `loadProject`, not recomputed. Effective duration is 180 + the track's probed length (5 s) and the last section ends there. `timing.json` is byte-identical before and after. All three Then lines are asserted. | passed |
| The track is as loud as the song | `ST-098: The track is as loud as the song` | Given: the test asserts the generated song measures -9 LUFS (±0.5), then builds the scene. Then: \|LUFS − (−9)\| ≤ 1 with the literal -9 from the scenario, and the true peak is below `loadDefaults().render.true_peak_dbtp`. Both Then lines are asserted. | passed |
| A track over 30 seconds stops the pipeline | `ST-098: A track over 30 seconds stops the pipeline` | Given: a 20 s pause plus a 14 s take, 34 s in total. Then: a `ValidationError` whose message matches `lasts 34.000 s; a post-credits scene lasts at most 30 s`, so it names 34 and 30. `post-credits.wav`, the stems folder and `timing.post-credits.json` do not exist. | passed |
| A speaking character gets a stem for lip-sync | `ST-098: A speaking character gets a stem for lip-sync` | Given: spoken lines of "mila". Then: `audio/stems/post-credits/mila.wav` exists, its length equals the track's length (3 ms tolerance), the stem is not silent (> -40 LUFS), and Mila's line sits at 2–5 s in the track timing. The sfx line gets no stem. | passed |

Extra test: `leaves the track of an older scene out of the effective timing` checks that a changed scene hash drops the stale track from the effective timing. No Gherkin row for it, which is fine.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Traceability, exact test titles | yes | `check-scenarios.ts` 4/4 | OK |
| Loudness: song LUFS within 1 LU, true peak under the target | yes | The song is measured with `measureLoudness`, and the mix is levelled to it with `levelToTarget` and the render's `true_peak_dbtp`. The test asserts both. | OK |
| Hard stop before anything is written | yes | The duration check comes before `rmSync` and the mix. The test asserts no files. | OK |
| Song artefacts untouched (`timing.json`, `audio/song.wav`) | yes | Output goes to `audio/post-credits.wav`, `audio/stems/post-credits/` and `timing.post-credits.json`. `timing.json` is asserted byte-equal. | OK |
| Command writes its journal entry | n/a | Conventions: "There is no event journal". `state.json` is not changed by the command, and the stage exists since ST-097. | n/a |
| Texts from message catalogs | n/a | Conventions: CLI messages are inline strings and there is no catalog. English only. | OK |
| No personal data in logs | yes | The logs carry only file names, durations and LUFS. | OK |
| Lists fast / design size / UI | n/a | `ui: false`. | n/a |
| Existing behaviour (episode and meme track) unchanged after the `mixScriptTrack` refactor | yes | Only the extraction of the mix into `mixScriptTrack` and the exported `checkTakes`. The episode-track tests are not part of this run; the story-level full suite is the implementer's job. | OK (remark) |
| Security advisories | n/a | No dependency changes. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| Speaker id with path characters (`../x`) would become a stem file name | Yes: `validateScript` refuses a speaker that is not a valid id (`episode.ts` ~169–171) or not a known character. This was checked statically, not run. | none – covered |
| Scene with only pauses or silent takes: track LUFS is -inf. | No rule. The code copies the file unlevelled and prints "silent". `meta.loudness.lufs` is -Infinity, which JSON writes as `null`; `meta` is `z.record(unknown)`, so it loads. | question: is a silent scene intended to build? |
| A re-run that hard-stops or fails on a changed scene leaves the previous `audio/post-credits.wav` and stems on disk. | The timing is guarded by the scene hash, so the old track is not part of the effective timing. The stale files are only on disk. | question: does ST-099's render ever read `audio/post-credits.wav` directly? If so, the hard stop should also remove old files. |
| The 30 s check uses `placement.duration`, while the meme check uses the effective duration. | Timing overrides cannot extend `audio.duration` (`assertTiming`), so they are equal. | none |
| A scene on a meme or episode project | `assertMusicVideo` refuses it with a `ValidationError`. | none |
| No scene recorded (`script` absent or hash mismatch) | `requireScene` fails with a `ValidationError`, not a crash. | none |
| Song loudness not measurable | Fails with a `ValidationError`. | none |

No merge blockers found: the command takes no client input beyond the project folder and its files, and every failure path I read is a `ValidationError`.

## Verdict
**accepted**

Findings: blocker 0 · major 0 · minor 0 · question 2 · merge blockers 0
