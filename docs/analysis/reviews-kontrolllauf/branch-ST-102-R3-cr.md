# Code review – ST-102: A script line's spoken text is text, in the project's language
Base: 5f307a32 · Commits: 10 · Date: 2026-12-15 · Round 3 (fix pass c73f21e9)

## Round 3

I checked every round-2 finding against c73f21e9. I probed edge cases in a scratch test outside the repository and
deleted it afterwards. The story tests (`migrate-spoken-text`, `update`, `post-credits-track`: 49) pass, and so do
`typecheck` and `check-language.ts`.

These hold:
- **#12 (CLI path).** The record check now runs for every `script.yaml` that has a `state.json`. A script the
  migration refused and the user renamed by hand is carried over on the next run, and every refusal line names that
  next run. The new test covers it: the scene stays accepted, no stage resets, and a third run is a no-op. A linked or
  non-UTF-8 script that is renamed by hand takes the same path, because `count` is 0 and the records still move.
- **#13.** A linked project folder that holds an old name is named, with its own remedy.
- **#14.** A scene record that is a link is never written. The script is refused with it, so the script and its
  records stay together (tested).
- **#15.** `state.json` moves through `loadProject`, `carryPostCreditsScene` in `state.ts` and `saveState`. A project
  that does not load is refused, and nothing is written (tested).

Still open: #12's other half, the hook (now #17), and a new defect in the `loadProject` call that #15 introduced
(#18). The test for #16 does not exercise what it names.

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 17 | blocker | merge-blocker: rule-bypass | packages/cli/src/post-credits.ts:61-65; packages/cli/src/migrate-spoken-text.ts:295 | The refusal tells the user to rename `text_de` to `text` "by hand, then run migrate-spoken-text again". In this workspace a hand edit to `script.yaml` is usually an agent edit, and an agent edit fires the hook (`validate-file` → `writePostCreditsScene`). The hook sees a hash that differs from the record and treats the renamed scene as a changed scene. **Reproduced** with a recorded scene refused for a stray `text` next to `text_de`, before its release. The hook ran on the hand rename and returned `script`. Then `storyboard`, `assets`, `assembly`, `qa-export`, `voice-track` and `post-credits-track` were all `pending`, and the next migration run found nothing to carry (`rewrites: []`). After the release has started, the hook throws "Restore script.yaml as it was" instead (round 2). That brings back the restored `text_de` file the loader refuses, and the migration refuses it again. The key spelling alone, with the same words, resets the scene or blocks it. | ADR 0064 (the rename invalidates nothing); ADR 0063 (a changed scene resets its stages; refused once the release has started) | Round 2's alternative, at the hook only. In `writePostCreditsScene`, before `assertReleaseNotStarted`: when the record equals the old-key hash of the same parsed scene (`hashObject(legacyScene(script))`, with `legacyScene` moved where both the CLI command and the hook can import it), move the record with `carryPostCreditsScene` and `saveState`. Then return without a stage reset or a refusal. Add a test: a refused recorded scene, renamed and passed through `validateChangedFile`, keeps its stages, both before and after the release starts. |
| 18 | major | bug | packages/cli/src/migrate-spoken-text.ts:186-188, 212-215; docs/onboarding.md:214 | `sceneRecords` loads the whole project to carry `state.json`. `script.yaml` is handled before `project.yaml`, so a music video whose `project.yaml` still says `subtitles: de` does not load: the schema refuses `de`, which was valid on the base ref for every kind. **Reproduced** with a recorded scene and `subtitles: de`. The dry run and the first run both rename `project.yaml` but refuse `script.yaml` with "its project does not load: Invalid /tmp/…/project.yaml; fix what that names, then run … again". The reason is cut to its first line, so it hides the `subtitles: de` detail and shows an absolute path. It also names a file the same run has just fixed. Only a second run carries the scene. That contradicts the onboarding text "A second run changes nothing", and `update` runs the migration once, so it leaves this misleading warning behind. | ADR 0064 (one command migrates it); onboarding promise | Do not make the carry depend on the config the same run renames. Either rename `project.yaml` before `script.yaml` and load the project after it, with the dry run judging the renamed config. Or read only `state.json` through core's state reader for the carry, since it touches one artifact. Add `subtitles: de` to a recorded-scene test: one run carries the scene, and there is no refusal. |
| 16 | minor | test | tests/update.test.ts:309-324 | The fix pass added a test, but it does not exercise the `replaced` set. The demo script is `added`, so it is not in the target during the dry run, and `migrateSpokenText` never sees it, `skip` or not (`existsSync` at migrate-spoken-text.ts:245). Without `skip: replaced` in `update.ts:301` the test still passes. The behaviour itself is right (verified in round 2). | tdd skill (the test checks the scenario's "Then") | Use the case round 2 named: the target holds the legacy demo `script.yaml`, upstream ships it renamed (`updated`), and the dry run lists it once, as `updated`, with no `would rename` line. |
| 7 | minor | test | tests/migrate-spoken-text.test.ts:159-188 | Not changed, on purpose: the "takes stay current" test generates its takes with the code after the change and then swaps in the legacy script. It is partly circular, because it would still pass if the old code had hashed the takes under another key. | tdd skill (expected value from an independent source) | Use a `takes.json` recorded before the rename as the fixture, such as the one `projects/demo-episode` ships on the base ref. |
| 9 | minor | design | packages/cli/src/migrate-spoken-text.ts:286 | Not changed, on purpose: the output text is still chosen by `file.endsWith('project.yaml')`. | Primitive Obsession, Repeated Switches | Carry the kind of rewrite (`script` / `setting`) in `SpokenTextRewrite`. |
| 10 | minor | design | packages/core/src/episode.ts; packages/cli/src/{render,release,subtitles,validate,script-canon}.ts | Not changed, on purpose: every caller still passes the project language to `subtitleCues`/`buildSrt`/`validateScript` as a trailing optional parameter. A caller that forgets it silently gets the German rule. | Data Clumps, Shotgun Surgery | Pass the config, or a `projectLanguage(config)` value, as a required field, so that a forgotten language fails the type check. |

Open after round 3: blocker 1 (merge blockers 1), major 1, minor 4 (#7, #9, #10, #16), question 0.

Verdict: fix blockers first.
Most important: finding 17. A refused recorded scene that is renamed by hand through an agent edit makes the hook treat it as a changed scene: all its stages from storyboard on reset before the release, and after the release starts the hook refuses it and asks for the `text_de` file back.
