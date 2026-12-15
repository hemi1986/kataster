# Code review – ST-102: A script line's spoken text is text, in the project's language
Base: ba8273fb · Commits: 6 · Date: 2026-12-15

Re-review of the fix pass (c10b78f3..HEAD) on round 1. These findings are fixed:

- **1, the post-credits scene hash.** The migration now moves `post-credits-scene:hash` and the built track's `meta.scene`, but only when they equal the old-key hash of the same words. I checked this against the base ref's own `ScriptSchema`. I parsed a legacy script with dialogue, chat, voiceover (with `pause_after`), sfx and pause lines under the base schema and hashed it. `hashObject(legacyScene(...))` of the migrated script gives the same hash. The records are written before the script, so a run that is cut off can be run again. The test takes its legacy hash from a hand-written parse, not from the code.
- **2, UTF-8.** Files are decoded with a fatal decoder. A non-UTF-8 file that holds an old name is refused.
- **3, symlinks.** Project folders that are links are skipped. A linked file, or one that resolves outside `projects/`, is refused.
- **4, the dry run.** A dry run now skips the files that `update` replaces first.
- **5, `project.yaml`.** The `project.yaml` rename is checked by parsing the result back.
- **6, atomic writes.** Files are written with `writeTextAtomic`.
- **8, tests.** Tests now cover refusal through `update`, the exit code, Latin-1, links and the scene.
- **11, the meme text.** The meme skill text is fixed.

`migrate-spoken-text` and `update` tests: 29 passed. `check-language.ts` passes.

The minors below were not marked for fixing in round 1 and remain open as notes for the user. Row 12 is new.

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 7 | minor | test | tests/migrate-spoken-text.test.ts:151-170 | The "keeps every take current" test still generates its takes with the post-change code and then swaps in the legacy script. Because `takeSource` hashes under the same code before and after, the test cannot catch a key change in how take hashes are computed. | tdd skill (expected value from an independent source) | Use a `takes.json` recorded before the rename as the fixture, such as the one `projects/demo-episode` ships on the base ref. |
| 9 | minor | design | packages/cli/src/migrate-spoken-text.ts:223, 238 | The kind of rewrite still travels as a file name. `count` means "lines" for a script and "1" for a setting. The fix pass added a second switch on the name (`name === 'script.yaml'` for the scene records) next to `file.endsWith('project.yaml')` in the output text. | Primitive Obsession, Repeated Switches | Give `SpokenTextRewrite` a `kind: 'script' \| 'subtitles'` and carry it in `FILES`. |
| 10 | minor | design | packages/core/src/episode.ts:389, 420; packages/cli/src/{render.ts:227, release.ts:515, subtitles.ts:17, validate.ts:47, script-canon.ts:256} | Every caller passes `project.config.release?.language` to `subtitleCues`, `buildSrt` and `validateScript` as a trailing optional argument. A caller that forgets it silently gets the German-speech rule. | Data Clumps, Shotgun Surgery | Make the project language a required field: pass the config, or a `projectLanguage(config)` value. |
| 12 | minor | bug | packages/cli/src/update.ts:300 | The dry-run skip set leaves out files `update` marks `added`, `updated` or `overwritten`, but not `removed`. A real run deletes a shipped file that upstream dropped and that is unchanged since the baseline, so the migration never sees it. If such a file is a demo `script.yaml` with `text_de`, the dry run still reports "would rename" for a file the real run deletes. This only happens when upstream drops a shipped demo script. | ADR 0012 (a dry run reports what a real run does) | Add `'removed'` to the actions whose paths a dry run skips. |

Verdict: ready to merge.
Most important: none of the open findings blocks the merge. The round-1 blocker (a recorded post-credits scene lost its hash) is fixed, and I checked the fix against the base ref's schema.
