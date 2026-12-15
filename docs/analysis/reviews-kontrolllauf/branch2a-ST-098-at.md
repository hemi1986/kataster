# Acceptance – ST-098: The post-credits track follows the song, as loud as the song
Date: 2026-12-15 · Tests run: `npx vitest run tests/post-credits-track.test.ts` → 5 passed, 0 failed; `npm run typecheck` green; `check-scenarios.ts ST-098` → 4/4 covered · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| The scene's track follows the song | tests/post-credits-track.test.ts | Given: 180 s song (real WAV, `timing.json`), scene with current takes (2 s + 3 s). When: `postCreditsTrack` (the stage's CLI command). Then: scene section starts at 180, effective duration and last section end = 180 + track length (5 s probed from the WAV), `timing.json` byte-identical. | pass |
| The track is as loud as the song | same | Song generated at -9 LUFS and asserted so. Track measured with `measureLoudness`: within 1 LU of -9 (literal); true peak below `render.true_peak_dbtp`. | pass |
| A track over 30 seconds stops the pipeline | same | 20 s pause + 14 s take. ValidationError matches "34.000 s … at most 30 s"; no `post-credits.wav`, no stem folder, no `timing.post-credits.json`. | pass |
| A speaking character gets a stem for lip-sync | same | Stem `audio/stems/post-credits/mila.wav` exists, its length equals the track's, the line is placed at 2–5 s, the stem is audible, no stem for the sfx line. | pass |

The extra test (older scene's track stays out of the effective timing) also passes.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Journal entry per command | no | Conventions: "There is no event journal"; the stage runner records the stage in `state.json`, as for `episode-track` | n/a |
| Texts from message catalogs | no | Hard-stop messages are developer-facing ValidationErrors, like the episode track's | ok |
| No personal data in logs | yes | Output names paths, durations, LUFS only | ok |
| Typecheck | yes | green | ok |
| Loudness within 1 LU, peak under target | yes | Scenario 2 | ok |
| Deterministic, no speech recognition | yes | Reuses `mixScriptTrack` (extracted from the episode track, which keeps its tests) | ok |
| UI / list performance | no | `ui: false` | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| A user override on a scene line that moves it into the song (probed: after a first build, `timing.overrides.json` with `hello` 100–103). `loadProject` accepts it (effective timing holds `["hello",100,103]`, inside the song) and the next `post-credits-track` run crashes with a raw ffmpeg "Command failed … Delay must be non negative" error instead of a ValidationError. The back-shift in `effectiveScene` gives a negative start. | Invariant of AGG-PostCreditsTrack: "starts where the song ends and never overlaps it"; crash rule (an input a client can send – the overrides file) | **fix now** – `merge-blocker: server-error`. Conservative fix: reject with the existing ValidationError path when an override puts a scene line (or word) before the song's end, or outside its scene section, in `effectiveScene` / `withPostCredits` consumers. |
| The same override in the effective timing of a loaded project (no track run): scene line overlaps the song's lyrics and the storyboard anchors resolve to it | same invariant "never overlaps it" | **fix now** – `merge-blocker: rule-bypass`. Same fix: reject scene-line overrides before the song's end when merging in `loadProject`. |
| A pause-only scene (silent track, exactly 30 s) | HS-264: 30 s is allowed | Probed: builds without error (silent file, empty stems). No finding. |
| Song silent (loudness not finite) | Levelling needs the song's loudness | Handled: ValidationError. No finding. |
| A failed rebuild after the first one (e.g. a hard stop after a script change) leaves the old `post-credits.wav` on disk | Scenario 3: "no track is written" | The old track is ignored through `meta.scene` (tested for the loaded timing). Question: delete the old WAV and stems on a hard stop? Not required by a rule; no change needed. |
| Scene lines other than sound and speech with a library sound in a music video | `projectLibrarySounds` extended to music videos | Not exercised by a test; the code path is the meme's. Remark only. |

Merge blockers: 2 (server-error, rule-bypass) – both from the same missing check on scene-line overrides.

Verdict: **not accepted**
