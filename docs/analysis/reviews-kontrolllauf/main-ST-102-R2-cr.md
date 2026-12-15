# Code review – ST-102: A script line's spoken text is text, in the project's language
Base: ba8273fb · Commits: 6 · Date: 2026-12-15 · Round 2 (the fix pass is c10b78f3..HEAD)

Round 1 had 11 findings: 1 blocker (a merge-blocker: rule-bypass), 2 majors and 8 minors. This round checks each fix in
the code and its test, and reviews the new code in the fix pass the same way as the first round.

**Fixed and verified:**
- **#1** (the recorded post-credits scene; merge blocker, now untagged). `sceneRecords` moves `post-credits-scene:hash` in
  `state.json` and `meta.scene` in `timing.post-credits.json` from the old-key hash to the renamed hash. It only moves a
  record that equals `hashObject(legacyScene(script))`. These two are the only readers of the scene hash
  (`project.ts:380, 394`, `post-credits.ts:61, 158`). `canonicalJson` sorts the keys, and the old schema had `text_de`
  only on the spoken kinds and `chat`, which is exactly `SUBTITLED_LINE_KINDS`, so `legacyScene` gives back the old hash.
  The records are written before the script, so a run that is cut off leaves a consistent state. The test builds the old
  hash from a parsed object written by hand, which is an independent source. It then checks `acceptedScene`,
  `postCreditsTiming`, `assertRecordedScene`, the hook (state stays byte-equal, stages unchanged, release started) and
  the idempotence. A changed scene that was never accepted stays unaccepted.
- **#2**: strict UTF-8 decoding. A non-UTF-8 file that holds an old name is refused, and one without an old name is
  skipped.
- **#3**: linked project folders are not entered. A linked file, or one whose real path is outside `projects/`, is
  refused.
- **#4**: in a dry run, `update` leaves out the paths it would have `added`, `updated` or `overwritten`.
- **#5**: `renameSubtitleSetting` parses the file back and refuses what it cannot rewrite. `printSpokenTextMigration`
  then sets exit code 1.
- **#6**: the files are written with `writeTextAtomic` and `writeJsonAtomic`.
- **#8**: there are tests now for a refused file under `update`, for the exit code and for #1–3.
- **#11**: fixed.

`check-language.ts` passes. The tests for `migrate-spoken-text`, `update` and `spoken-text-field` pass (37/37).

**Still open from round 1:** #7, #9 and #10 are unchanged. The fix pass does not say why, so they are listed again
below. The new code has no new finding at blocker or major level.

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | minor | test | tests/migrate-spoken-text.test.ts:151-172 | Round 1 #7, unchanged. "keeps every take current" creates its takes with the code after the change (`await voiceTrack(project)`) and only then swaps in the legacy script. So it never proves that takes recorded *before* the rename stay current. The test would still pass if the base code had hashed the words under another key. | tdd skill (the expected value comes from an independent source) | Use a `takes.json` recorded before the rename as the fixture. One option is the file `projects/demo-episode` ships on the base ref, checked in as a fixture. Do not regenerate it in the test. |
| 2 | minor | design | packages/cli/src/migrate-spoken-text.ts:28, 238 | Round 1 #9, unchanged and now a little wider. `count` means "lines renamed" for a script and `1` for a setting. The output line still picks its wording with `file.endsWith('project.yaml')`. `carried` was added and only applies to the script kind. | Primitive Obsession, Repeated Switches | Make `SpokenTextRewrite` a union on `kind: 'script' \| 'subtitles'`. Only the script variant has `count` and `carried`. |
| 3 | minor | design | packages/core/src/episode.ts:389, 420; packages/cli/src/{render.ts, release.ts, subtitles.ts, validate.ts, script-canon.ts} | Round 1 #10, unchanged. Every caller passes `project.config.release?.language` as a trailing optional argument. A caller that leaves it out silently gets the German `text_en` rule. | Data Clumps, Shotgun Surgery | Make the language a required parameter: the config, or `projectLanguage(config)`. Then a caller that forgets it fails the type check. |

Verdict: ready to merge
Most important: #1 – the takes test still doesn't prove that takes recorded before the rename stay current. It is a minor finding: the blocker from round 1 is fixed and verified.
