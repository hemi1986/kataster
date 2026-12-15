# Code review – ST-102: A script line's spoken text is text, in the project's language
Base: 5f307a32 · Commits: 10 · Date: 2026-12-15 · Round 3 (fix pass c73f21e9; earlier rounds: marathon/2026-11-30-2, 9859f89)

## Round 3

I checked findings 12-16 against c73f21e9. The merge 1a1fe318 brings in only the base, so it is outside this diff. I
also did a bug pass over the new paths: a carry-over with nothing left to rename, the record link check, the
`loadProject`/`saveState` route, and a linked project folder. I probed one case in a test outside the repository and
deleted it afterwards. The story tests (5 files, 75 tests), `typecheck` and `check-language.ts` pass.

These hold:
- **A refused scene renamed by hand is carried over (finding 12).** The record check now runs for every `script.yaml`
  with a `state.json`. With `count` 0 only the records are written. The new test covers the case exactly as suggested:
  a refusal, a rename by hand, then a second run. The scene validates, the stages are unchanged, the hook accepts, and a
  third run is a no-op. A run cut off between `timing.post-credits.json` and `state.json` still converges, because each
  record is compared to the old hash on its own.
- **A linked project folder is named (finding 13).** It is read through the link and never written.
- **A record that is a link refuses the script (finding 14).** Nothing is written, and the test checks that the link
  survives. Because a linked project folder is skipped, "outside projects/" can only come from a linked record, so the
  remedy "replace … with the file it links to" fits both reasons.
- **The state now goes through core (finding 15).** It moves through `loadProject`, `carryPostCreditsScene` in
  `state.ts` (no stage reset) and `saveState`. `rules/pipeline.md` and the artifact's doc comment list the new writer.
- **An update dry run lists a script upstream ships already renamed once (finding 16).** The new test uses `added`
  instead of `updated`. It runs through the same `replaced` set in `update.ts`, so the seam is covered.

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 17 | major | bug | packages/cli/src/migrate-spoken-text.ts:186-188, 212-215; docs/onboarding.md:214 | Routing the state through `loadProject` (the fix for finding 15) adds a false refusal. `loadProject` parses `project.yaml` with the new schema, and `FILES` handles `script.yaml` before `project.yaml`. So a music video that has a recorded scene and `subtitles: de` gets its script refused on the first run with "its project does not load: Invalid …/project.yaml; fix what that names". The exit code is 1, and `update` warns. **Reproduced:** in the dry run, the script is refused and `project.yaml` would be renamed. In the first real run, the script is refused and `project.yaml` is renamed. Only the second run renames the script and carries both records. The dry-run plan is wrong every time, and the page says "a second run changes nothing" even though here a second run is required. The remedy names nothing: the first line of the error is only "Invalid <path>". The schema allows `subtitles` on every kind, and the loader refuses `de` (`schema.ts:53`). | ADR 0064 (the migration renames both names; the loader names the command); onboarding.md:214 | Handle `project.yaml` before `script.yaml` in each folder. In a dry run, do not treat a `project.yaml` the same run would rename as "does not load". For example, load the project only in the real run, or check the state alone (`StateSchema`). Add a test: a music video with `subtitles: de` and a recorded scene. One run should refuse nothing, carry both records and leave the scene accepted. The dry run should list both files. |
| 18 | minor | output | packages/cli/src/migrate-spoken-text.ts:289 | A script renamed by hand prints "already text; the post-credits scene stays recorded (…)" in a dry run too, so the dry run reads as if the records had moved. The other lines use `would rename`. | Mysterious output; same switch as #9 | In a dry run, write "would carry the post-credits scene's records over (…)". |

## Round 2, re-checked

| # | Severity | Area | File:line | Finding | Source | Suggested direction |
|---|---|---|---|---|---|---|
| 12 | fixed | rule-bypass | packages/cli/src/migrate-spoken-text.ts:159-199, 266-276 | Fixed and tested (see above). Finding 17 is a regression from the related fix for 15. | ADR 0064, ADR 0063 | – |
| 13 | fixed | files | packages/cli/src/migrate-spoken-text.ts:202-210, 236-239 | Fixed and tested. | – | – |
| 14 | fixed | files | packages/cli/src/migrate-spoken-text.ts:179-184 | Fixed and tested. | – | – |
| 15 | fixed | design | packages/core/src/state.ts:461-472 | Fixed. See finding 17 for the side effect. | rules/pipeline.md | – |
| 16 | fixed | test | tests/update.test.ts:309-324 | Fixed. | tdd skill | – |
| 7, 9, 10 | minor | – | – | Not changed, on purpose; still open as in round 1. | – | As in round 1. |

Open after round 3: blocker 0 (merge blockers 0), major 1 (#17), minor 4 (#7, #9, #10, #18), question 0.

Verdict: ready to merge. No blocker is open, but fix #17 in this story.
Most important: finding 17. A music video with `subtitles: de` and a recorded scene needs two runs, and its dry run always shows a refusal that names nothing.

## Round 2

I checked every round-1 finding against 9859f89. I also did a bug and files pass over the fix: the carry-over, a cut-off
run, and the refusals. I probed edge cases in a scratch script outside the repository and deleted it afterwards.
The story tests (29), `typecheck` and `check-language.ts` pass.

These hold:
- **The carry-over moves only the accepted scene.** It moves a record only when the record equals the hash of the
  renamed script mapped back to `text_de`. That hash matches only when the parsed scene on disk is the scene the hook
  accepted. The test "leaves the records of another scene alone" covers an unaccepted edit. The mapping is right for
  every legacy kind: the base schema had `text_de` on exactly `dialogue`, `voiceover`, `announcement` and `chat`, which
  is `SUBTITLED_LINE_KINDS`. A scene with a chat line carries over too (probed). `canonicalJson` sorts keys, and the
  loader and the migration parse YAML the same way (plain `parseYaml`, BOM kept by both).
- **The independent expected value.** The test's `LEGACY_PARSED` is written by hand, so it is not tautological.
- **A cut-off run can be repeated.** It writes the records first, then the script. I probed a run cut off after both
  records and one cut off between `timing.post-credits.json` and `state.json`. In both cases a second run ends with the
  scene accepted and the track current. Between the two runs the loader refuses `text_de` anyway.
- **Other recorded hashes stay current.** Render input hashes take subtitle cues, not the subtitle setting.
  `withPostCredits` does not copy the track's `meta`. No other recorded hash covers the script's key names.
- **The refusals.** A `subtitles` that does not parse, or is nested, is left to the loader's own error, so it does not
  loop back to the command.

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 12 | blocker (fixed in round 3) | rule-bypass | packages/cli/src/migrate-spoken-text.ts:223, 246; docs/onboarding.md:214 | Finding 1 is still open for a recorded scene the migration refuses. The refusal line tells the user to "rename text_de to text … by hand". After a hand rename the file holds no old key, so a second run has `count` 0 and never reaches `sceneRecords`. The record keeps the old-key hash, and the scene drops out. **Reproduced** with a released, recorded scene where one line has a stray `text` next to `text_de` (refused: "Map keys must be unique"). After the hand rename and a second run: `rewrites: []`, `loadProject(...).script` is undefined. The hook throws "the release has started … Restore script.yaml as it was", and the loader refuses the restored `text_de` file. That is the same dead end as round 1. A linked or non-UTF-8 `script.yaml` of a recorded scene leads to it the same way. | ADR 0064 (the rename invalidates nothing), ADR 0063 (scene recorded by hash; immutable once the release started) | Conservative: run the record check for every `script.yaml` with a `state.json`, not only for a renamed one. A record that equals the old-key hash of the file's current words moves, also when the file has nothing left to rename. End the refusal line with "then run `migrate-spoken-text` again". Add a test: a refused recorded scene, renamed by hand, then a second run leaves the scene accepted and the track current. The alternative is round 1's other option: compare the scene hash in a key-stable form in `acceptedScene` and in the hook. |
| 13 | minor | files | packages/cli/src/migrate-spoken-text.ts:194 | The run skips a linked project folder without a word, so the fix for finding 3 is only partly done. Nothing is written outside any more. But a linked folder that holds `text_de` is neither renamed nor named (probed: `rewrites: [], refused: []`). The loader then refuses the script and names `migrate-spoken-text`, which says "nothing to rename". `docs/onboarding.md:214` promises that "a file that is a link … is left as it is and named". | ADR 0064 (the loader names the command that migrates it); same loop as round-1 finding 5 | List a linked project folder whose `script.yaml` or `project.yaml` holds an old name (`LEGACY_HINT`) in `refused` with "a link". |
| 14 | minor | files | packages/cli/src/migrate-spoken-text.ts:151-161, 227 | The carried records skip the link check the script gets. The atomic rename replaces a linked `state.json` or `timing.post-credits.json` with a regular file that holds the new hash, and the link's target keeps the old one. Probed with `state.json -> state.real.json`: the link is gone afterwards. That contradicts the doc comment at :196 ("a linked file … is never written"). | rules/workspace.md (the one rewrite under `projects/` is the spoken-text rename) | Run `outsideReason` on each record before writing it. If one is a link, refuse the script with "a link", so that the script and its records stay together. |
| 15 | minor | design | packages/cli/src/migrate-spoken-text.ts:157-161 | The CLI writes the post-credits record into `state.json` itself, as a raw JSON patch. It skips `state.ts` and `saveState`, so the knowledge of how a scene is recorded now lives in two places. The raw write is a deliberate choice: no stage reset. | rules/pipeline.md (change a state rule in `state.ts`; route state writes through core's transitions and `saveState`); Feature Envy | A transition in `state.ts` that only moves the scene record from one hash to another, with no reset, used through `loadProject`/`saveState`. |
| 16 | minor | test | tests/migrate-spoken-text.test.ts:135-140; packages/cli/src/update.ts:299-301 | The fix for finding 4 is tested only at `migrateSpokenText`, with a `skip` set built by hand. No test covers the `replaced` set that `update` builds from its `changes`, for example a dry run where a shipped demo file is `updated`. | tdd skill (the scenario's "Then" at the seam) | Add an `update --dry-run` test where upstream already ships the renamed demo file: it is listed once, as `updated`. |

## Round 1, re-checked

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | fixed | rule-bypass | packages/cli/src/migrate-spoken-text.ts:143-164, 223-228 | Fixed for every file the migration renames. `state.json`'s `post-credits-scene:hash` and the track's `meta.scene` move to the renamed scene's hash only when they equal the old-key hash of the same words. The test shows that a released scene stays accepted: it validates, the hook writes nothing, no stage resets, and a second run is a no-op. The refused path is still open as finding 12. | ADR 0064, ADR 0063 | – |
| 2 | fixed | files | packages/cli/src/migrate-spoken-text.ts:199-207 | Fixed: the file is decoded with `TextDecoder('utf-8', { fatal: true })`. A non-UTF-8 file that holds an old name is refused, and nothing is written. | – | – |
| 3 | fixed | files | packages/cli/src/migrate-spoken-text.ts:166-171, 194, 218 | Fixed: nothing is written outside `projects/`. A linked file is refused, and a linked folder is not entered. The unnamed linked folder is finding 13, and the records are finding 14. | – | – |
| 4 | fixed | bug | packages/cli/src/update.ts:299-301 | Fixed: a dry run leaves out `added`, `updated` and `overwritten` paths. The test gap is finding 16. | – | – |
| 5 | fixed | bug | packages/cli/src/migrate-spoken-text.ts:96-108 | Fixed: the rename is checked by parse-back, and a `subtitles: de` the pattern cannot see is refused. Tested, including exit code 1. | – | – |
| 6 | fixed | files | packages/cli/src/migrate-spoken-text.ts:228 | Fixed: the file is written with `writeTextAtomic`. | – | – |
| 7 | minor | test | tests/migrate-spoken-text.test.ts | Not changed, on purpose; still open as in round 1 (the "takes stay current" test generates its takes with the new code). | tdd skill | As in round 1. |
| 8 | fixed | test | tests/update.test.ts:297-307; tests/migrate-spoken-text.test.ts:182-343 | Fixed: the update tests now cover a refused file (a warning, nothing written), the exit code, and findings 1-3. | – | – |
| 9 | minor | design | packages/cli/src/migrate-spoken-text.ts:238 | Not changed, on purpose; the output text is still chosen by `file.endsWith('project.yaml')`. | Primitive Obsession, Repeated Switches | As in round 1. |
| 10 | minor | design | packages/core/src/episode.ts; packages/cli/src/* | Not changed, on purpose; the project language is still a trailing optional parameter. | Data Clumps, Shotgun Surgery | As in round 1. |
| 11 | fixed | language | workspace/.claude/skills/new-meme/SKILL.md:9 | Fixed: it now says "speech in the project's language (ADR 0051, ADR 0064)". | – | – |

Open after round 2: blocker 1 (merge blockers 1), major 0, minor 7 (#7, #9, #10, #13, #14, #15, #16), question 0.

Round 2 verdict (superseded by round 3 above): fix blockers first.
Round 2's most important finding: 12. A recorded post-credits scene that the migration refuses and the user then renames by hand, as the refusal line tells them to, drops out, and once its release has started there is no way back.

## Current verdict (round 3)

Open: blocker 0 (merge blockers 0), major 1 (#17), minor 4 (#7, #9, #10, #18), question 0.

Verdict: ready to merge. Fix #17 in this story.
Most important: finding 17. A music video with `subtitles: de` and a recorded scene needs two migration runs, and its dry run always shows a refusal that names nothing.
