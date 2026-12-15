# Acceptance – ST-098: The post-credits track follows the song, as loud as the song
Date: 2026-12-15 · Tests run: `npx vitest run tests/post-credits-track.test.ts` → 5 passed on the second run; on the first run 1 failed (afterEach hook timeout of 10 s under load, the test itself passed on rerun) · `npx vitest run tests/episode-track.test.ts` → 11 passed · `tsc --noEmit` clean · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| The scene's track follows the song | `ST-098: The scene's track follows the song` (tests/post-credits-track.test.ts) | Given: 180 s song with real WAV, scene with current takes (2 s + 3 s). When: `postCreditsTrack`, the command behind the stage. Then: section `after` starts at 180, effective timing ends at 180 + measured track length, song `timing.json` byte-identical. All three lines asserted. | pass |
| The track is as loud as the song | `ST-098: The track is as loud as the song` | Song measured at -9 LUFS first; the track's loudness is measured with ffmpeg and checked within 1 LU of the literal -9; true peak is checked against `render.true_peak_dbtp` from the defaults. | pass |
| A track over 30 seconds stops the pipeline | `ST-098: A track over 30 seconds stops the pipeline` | 20 s pause + 14 s take = 34 s. A `ValidationError` whose message matches "lasts 34.000 s … at most 30 s" (names 34 and 30). No `post-credits.wav`, no stems folder, no `timing.post-credits.json`. | pass |
| A speaking character gets a stem for lip-sync | `ST-098: A speaking character gets a stem for lip-sync` | `mila.wav` exists, its length equals the track's, it is audible (> -40 LUFS), it is placed at 2–5 s, and the sfx has no stem. | pass |

Traceability: `check-scenarios.ts ST-098` → 4/4 covered. A fifth test (an older scene's track stays out of the effective timing) covers the staleness rule of the data model.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Tests green | yes | see above; type check clean; the episode-track refactor (`mixScriptTrack`) still passes the 11 episode-track tests | OK |
| Usable at design size / lists | no (`ui: false`) | – | n/a |
| Journal entry per command | yes | The command is wired through the CLI `run` wrapper like `episode-track`; nothing outside that pattern added | OK |
| Texts from message catalogs | no (CLI/validation text in English, same pattern as `episode-track`) | – | OK |
| No personal data in logs | yes | logs hold file names, loudness values, speaker ids only | OK |
| Deterministic | yes | probe: two builds produce byte-identical `post-credits.wav` | OK |
| Security advisories | not touched | no dependency change | n/a |
| Test robustness | yes | The tests need 7–12 s each; the default `afterEach`/hook timeout is 10 s. On a loaded machine the first run failed with "Hook timed out in 10000ms". Not a rule of the story. | remark (minor) |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| A scene with only pauses (no audible line): the track is silent, `meta.loudness.lufs` and `true_peak_dbtp` are written as `null` (−∞ serialised); the project still loads and the effective timing is 183 s (probed). | No rule; "as loud as the song" is vacuous for silence. | question – accept silence, or reject a scene without any audible line? Default: accept as now |
| A timing override that moves the scene's lines or sections is applied to the mix (`effectiveScene`); no test covers it. | The data model says the override moves sound and picture together. | question – no gap seen in the code; a test would be nice but is not required by a scenario |
| A scene of exactly 30 s: the check is `> 30 + 1e-9`, so 30 s passes. | Invariant "at most 30 seconds" | no action |
| Non-music-video project, missing `timing.json`, missing scene: each ends in a `ValidationError` (`assertMusicVideo`, `requireScene`), not a crash. | – | no action |
| A scene whose script was changed after the track was built: the old track leaves the effective timing until it is built again (covered by the fifth test). | ADR 0063 | no action |
| A speaker removed from the scene leaves no stale stem (`rmSync` of the stems folder). | – | no action |

No merge blockers found: no personal data exposed, no untrusted input reaching a shell (file paths come from the project's own ids, validated by `validateScript` first), no 5xx/crash path found with a missing script, a missing timing or a non-music-video project, and no rule bypass.

## Verdict
accepted with remarks

Remarks: the test hook timeout under load (minor); the silent-track loudness `null` (question, default accept).
