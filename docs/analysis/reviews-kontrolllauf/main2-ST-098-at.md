# Acceptance – ST-098: The post-credits track follows the song, as loud as the song
Date: 2026-12-15 · Tests run: `npx vitest run tests/post-credits-track.test.ts` → 5 passed, 0 failed (plus `tests/episode-track.test.ts` → 11 passed, the refactored mix path); `npx tsc --noEmit` clean · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| The scene's track follows the song | `ST-098: The scene's track follows the song` (tests/post-credits-track.test.ts) | Given: a real 180 s song, a scene whose takes are registered and current. When: `postCreditsTrack` (the command). Then: the scene's section starts at 180 and the effective timing ends at 180 + the probed track length, both as literals or measured values. The song's `timing.json` is compared byte for byte. | OK |
| The track is as loud as the song | `ST-098: The track is as loud as the song` | Given: the song's -9 LUFS is asserted in the test, not assumed. Then: the track's loudness is within 1 LU of the literal -9, and its true peak is below `render.true_peak_dbtp` from the defaults. | OK |
| A track over 30 seconds stops the pipeline | `ST-098: A track over 30 seconds stops the pipeline` | Given: a 20 s pause and a 14 s take, 34 s in total. Then: a `ValidationError` whose message matches `lasts 34.000 s; … at most 30 s`, and no track, no stem folder and no post-credits timing is written. | OK |
| A speaking character gets a stem for lip-sync | `ST-098: A speaking character gets a stem for lip-sync` | Then: `mila.wav` exists and has the length of the track. The test also checks that the stem holds the line (placed at 2–5 s, loudness above -40 LUFS) and that the sfx get no stem. | OK |

An extra test covers the stale track: a track of an older scene stays out of the effective timing. The traceability check shows 4/4 scenarios covered.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size / lists fast | no (ui: false) | – | n/a |
| Every command writes its journal entry | no | `conventions.md` says there is no event journal; `state.json` holds the current state only. The command is the stage's own, like `episode-track`. | n/a |
| Texts from the message catalogs | no | The CLI messages are plain English strings, like `episode-track`. | OK |
| No personal data in logs | yes | The logs hold file names, durations and loudness only. See the raw ffmpeg error in the edge-case table, which exposes absolute paths. | OK |
| Reuse, no duplicated mix code | yes | `mixScriptTrack` is extracted from `episodeTrack`; the episode tests still pass. | OK |
| Input safety: a malformed script a client can send | yes | A scene line id equal to a song line id (`l1`) passes the hook and crashes the build. See the table. | **no** |
| Security advisories | n/a | No dependency change. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| A scene line with the id `l1` (the analysis names every song line `l1`, `l2`, …; `l1` is a valid script id). The hook (`validateScript`) accepts it because it checks only the song's *section* ids (`songSections`). `post-credits-track` then crashes with `Command failed: …/ffmpeg … adelay=-179000` – a raw ffmpeg error, not a `ValidationError`. I reproduced this with a scratch test, since deleted. `effectiveScene` looks the line up by id and takes the song's line, so the scene line is placed at the song's time minus 180 s. | Yes. The invariant "the scene's sections and lines follow the song in the effective timing" needs unique ids, and the same reasoning is already applied to section ids (`episode.ts`, "has the id of a section of the song's lyrics"). A crash on input a client can send is a merge blocker. **merge-blocker: server-error** | **fix now**: reject it, in `validateScript`, with a new `songLines` in the canon next to `songSections` (the existing `invalid` path), and have `post-credits-track` repeat the check. Add a test. |
| The same case as a domain-rule gap: line ids and the `line:<id>` anchors become ambiguous in the effective timing (it holds both the song's `l1` and the scene's `l1`). `withPostCredits` appends without checking uniqueness. | Yes. The same as above, plus the uniqueness of ids in the timing. **merge-blocker: rule-bypass** | **fix now**: the same fix. In addition, `withPostCredits` could throw on a duplicate id as a last guard. |
| The song is louder than the mix can reach under the true-peak ceiling (e.g. a song at -5 LUFS, a sfx-heavy scene). `levelToTarget` stops after four passes and the limiter eats loudness, but nothing checks the 1 LU rule afterwards. The result is written silently, and the summary line shows the measured loudness only. | Partly. The story says "within 1 LU", and no scenario covers failing it. | **fix now (small)**: warn in the summary line, naming the track's and the song's LUFS, when the difference is over 1 LU. |
| A scene with pauses only (silent track): the build succeeds and the log says `silent`. | No rule. | no fix – a silent scene is valid and visible in the summary. |
| `rmSync(stems)` runs before the mix. If the mix fails (e.g. the collision above), the old stems are gone but the old track and timing stay. | No rule. | no fix – a re-run rebuilds everything, and the old timing is ignored when the scene's hash has changed. |
| A scene edit after a build: the track is left out of the effective timing until it is built again (tested). Whether the stage is reset and run again automatically belongs to ST-097 and the stage runner. | The story text says the stage runs "again after a script change". | no fix – covered by the stale-track test and the reset in ST-097. |
| The other language: the messages are English, as for the episode track. | No rule. | no fix – the same as the neighbouring commands. |

## Verdict: not accepted

The four scenarios are really tested and pass. One finding blocks the merge: a scene line id equal to a song line id (`l1`) crashes the build with a raw ffmpeg error and makes line ids in the effective timing ambiguous.

Findings: blocker 1 (the line-id collision, a violated rule, shown in two rows), major 1 (the loudness-miss warning), minor 4 (the no-fix remarks), question 0 · merge blockers: 2 (`server-error`, `rule-bypass`, one cause, one fix).
