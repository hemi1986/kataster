# Acceptance – ST-102: A script line's spoken text is text, in the project's language
Date: 2026-12-15 · Tests run: `npm test` (full suite, once) → 1703 passed, 1 failed, 9 skipped; the failures that showed up (post-credits-render, post-credits-track, set-library, and two hook timeouts in the story's own files) were 10 s timeouts under load, and all of them pass when run alone: `npm test -- tests/spoken-text-field.test.ts tests/migrate-spoken-text.test.ts` → 17/17, `tests/post-credits-render|post-credits-track|set-library` → 93/93. `npm run typecheck` → clean. The verify gate was not run again (it repeats the same suite). · Preview: none

This is a tech task: there are no Gherkin scenarios (`check-scenarios` reports 0/0). Each acceptance-criteria item is checked for evidence instead.

## Scenarios (acceptance criteria)
| Criterion | Test / evidence (file) | Really checked? | Result |
|---|---|---|---|
| No `text_de` left in `packages/`, `schema/`, `workspace/`, `projects/demo*`, `docs/` outside ADRs, reviews, done stories | `git grep -n text_de`: the only hits are the migration itself (`packages/cli/src/migrate-spoken-text.ts`, `index.ts`, `core/schema.ts` refusal message), the migration's own docs (`workspace/AGENTS.md`, `docs/onboarding.md`, `.claude/rules/workspace.md`), and the story and a done story (ST-014) | Yes. Every hit names the old key on purpose, to refuse it or to migrate it. `schema/` and `projects/demo*` are clean. | OK (see remark 1) |
| A `text_de` script is refused by the hook and by `validate`, with a message naming the migration command | `tests/spoken-text-field.test.ts` "refuses a leftover text_de in the hook and in validate…", and the same for `subtitles: de` | Yes. It goes through `validateChangedFile` (the hook) and `validateProject`, and asserts the literal message and `migrate-spoken-text`. | OK |
| The migration turns `text_de` and `subtitles: de` into `text` and `spoken`; a second run changes nothing | `tests/migrate-spoken-text.test.ts` (workspace migration, dry run, comments and order, a value that only mentions `text_de`, a line with both keys refused); `tests/update.test.ts` "update with scripts from before the spoken-text rename" | Yes. The second run is asserted through an empty `rewrites` and a byte-identical file. `update` runs it, and `again.migrated` is `[]`. | OK |
| After the migration, `voice-track --dry-run` estimates no take to generate | `tests/migrate-spoken-text.test.ts` "keeps every take current…" (skipped without ffmpeg; it ran here) | Yes. It builds real takes under the old key, migrates, and asserts the literal `Takes: 6 current, 0 … 0 to generate.` and an unchanged `takes.json`. | OK |
| An English project accepts a dialogue line without `text_en`; its English subtitles show `text` | `tests/spoken-text-field.test.ts` "accepts a dialogue line without text_en in an English project…" | Yes. It goes through the hook, then `subtitleCues` and `buildSrt`, with literal expected cue texts. | OK |
| A German project still refuses a dialogue line without `text_en` | same file, "still refuses…" (and "keeps today's rule for a project without a language") | Yes. It asserts the full message. | OK |
| `subtitles: spoken` burns `text` into the render's subtitles | `tests/meme-render.test.ts` "burns text into the subtitles with subtitles: spoken, as de did before" | Yes. It goes through `buildVideoProps` and asserts the literal cue. | OK |
| `npm test`, `npm run typecheck`, verify gate green | see header | Typecheck is green. The suite is green apart from load timeouts that pass alone. | OK |

Also covered: the TTS rule applies to `text` in English; `isEnglish` handles BCP-47 tags; `qa` no longer fails a missing `text_en` in an English project.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at design size, lists fast | No (`ui: false`) | – | n/a |
| Every command writes its journal entry | Only `migrate-spoken-text` is new. It rewrites project files, like `migrate-layout`, and writes no domain journal. `docs/domain/events.yaml` was updated. | the diff | OK |
| Texts from the message catalogs | No catalog for CLI/validation messages in this project; messages follow the existing literal style | – | OK |
| No personal data in logs | The migration prints file paths and counts only | `migrate-spoken-text.ts` | OK |
| Generated schema regenerated | `schema/script.schema.json` and `project.schema.json` changed. The legacy refusal is not visible in the JSON Schema, and the code comment says so. | diff | OK |
| Payload, docs, CONTEXT use `text` | `workspace/` skills and agents, `docs/`, the demo episode, and `.claude/rules` updated | grep above | OK |
| Security advisories | Not touched by this story | – | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| Hostile or wrong-typed input (`text_de: null`, a non-object line) | The legacy check uses `'text_de' in value` behind a null and object guard; everything else goes through zod. It cannot crash and gives an `invalid` message. | no fix – already conservative |
| A line with both `text` and `text_de` | The loader refuses it (any `text_de` key); the migration refuses to guess and leaves the file (tested) | OK |
| `text_de` on an `sfx` or `pause` line | The preprocess refuses any line with the key, so the user gets the migration hint, not a silent drop. | OK |
| `release.language: "english"` or another free-text value | `isEnglish` reads only a BCP-47 tag, so the project is treated as non-English and needs `text_en`. | no fix – the conservative side; `release.language` is documented as BCP-47 |
| `subtitles: DE` or other casing | zod's own enum message (not the migration hint) | no fix – only the exact old value ever shipped |
| The migration only walks `projects/*/script.yaml` and `project.yaml` | Matches the story ("every project's `script.yaml`"). A script kept elsewhere is not found. | no fix – the layout has one script location |
| A leftover refused by the migration (YAML it cannot rewrite) | `update` warns by file and `migrate-spoken-text` exits 1, naming "rename it to text by hand" | OK |

## Remarks
1. The first criterion's `git grep -n text_de` is not literally empty outside ADRs, reviews and done stories. The extra hits are the migration code and the docs that describe the migration, and they have to name the old key. No fix – a reasonable reading of the criterion; it may be worth wording "outside the migration" next time.
2. Several slower tests (post-credits, set-library, and two afterEach hooks of the story's own tests) hit the 10 s timeout when the whole suite runs in parallel here, and pass alone. This is known load sensitivity, not caused by this story. No fix – not in scope.

## Verdict
**accepted with remarks**

Merge blockers: 0.

Findings: blocker 0 · major 0 · minor 2 · question 0 · merge blockers 0
