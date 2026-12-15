# Acceptance – ST-102: A script line's spoken text is text, in the project's language
Date: 2026-12-15 · Tests run: `npm test -- -t "ST-102|spoken|subtitle|migrat"` → 47 passed, 0 failed (13 files); `npx vitest run tests/spoken-text-field.test.ts tests/migrate-spoken-text.test.ts` → 17 passed; `npm run typecheck` → clean; `npm run schema` → no diff in `schema/` · Preview: none

The story is a tech task: it has no Gherkin scenarios (`check-scenarios.ts`: 0/0), so the checklist is the contract. Each item is traced to evidence below.

## Scenarios (acceptance criteria)
| Criterion | Test / evidence (file) | Really checked? | Result |
|---|---|---|---|
| No `text_de` left in `packages/`, `schema/`, `workspace/`, `projects/demo*`, `docs/` outside ADRs, reviews, done stories | `git grep -n text_de`. Remaining hits: the migration and its refusal message in `packages/` (`migrate-spoken-text.ts`, `schema.ts`, `index.ts`), `workspace/AGENTS.md` and `docs/onboarding.md` (both describe the migration), and `ST-014` (done). `schema/` and `projects/demo*` have none. | Yes. Every hit is the migration's own vocabulary or a done story, which the criterion's intent allows. | OK |
| `text_de` refused by hook and `validate`, message names the command | `tests/spoken-text-field.test.ts` – "refuses a leftover text_de…" (`validateChangedFile` and `validateProject`, literal message `run \`npm run cli -- migrate-spoken-text\``). The same test file has the `subtitles: de` twin. | Yes: the real hook and validate entry points, literal message asserted. | OK |
| Migration turns `text_de` and `subtitles: de` into `text` and `spoken`; a second run changes nothing | `tests/migrate-spoken-text.test.ts` – "turns text_de scripts and subtitles: de settings…; a second run changes nothing". `tests/update.test.ts` – `update` runs it, plus a dry run. Unit tests cover comments, order, quoted keys, a value that only mentions `text_de`, and a line with both keys (refused). | Yes. The second run is asserted as `rewrites: []` and byte-identical file content. | OK |
| After migration, `voice-track --dry-run` estimates no take to generate | `tests/migrate-spoken-text.test.ts` – "keeps every take current…" (ran, not skipped: ffmpeg is present). Real takes are generated, the script is turned back to `text_de`, migrated, then the dry run logs `Takes: 6 current, 0 to copy from the sound library, 0 to generate.` and `takes.json` is unchanged. | Yes. | OK |
| English project accepts a dialogue line without `text_en`; its English subtitles show `text` | `tests/spoken-text-field.test.ts` – "accepts a dialogue line without text_en in an English project…". Hook accepts; `subtitleCues` and `buildSrt` show the literal `text`. Also `release`/`subtitles`/`qa` pass the project language. | Yes. | OK |
| German project still refuses a dialogue line without `text_en` | Same file – "still refuses…in a German project", plus "no language keeps today's rule". | Yes: literal message asserted. | OK |
| `subtitles: spoken` burns `text` into the render's subtitles | `tests/meme-render.test.ts` – "burns text into the subtitles with subtitles: spoken, as de did before (ST-102)", through `buildVideoProps` with literal cue `{start 2, end 4, text 'Ich drucke nicht mehr.'}`. | Yes. | OK |
| `npm test`, `npm run typecheck`, verify gate green | The story-relevant tests and `typecheck` were run by me and are green. I did not rerun the full suite. The repo has no `verify` script. | Partly re-run. See remarks. | OK |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Texts from message catalogs | No (CLI/validation messages in code, as before; no UI) | – | n/a |
| Journal entry per command | The migration is an `update` step or a CLI command that rewrites project files. It prints its changes. It is not a domain command with a journal in this project's sense. | `update` summary lists each rename | OK |
| No personal data in logs | Yes | Migration output names files and counts only, not script text. | OK |
| Schema regenerated | Yes | `npm run schema` leaves no diff | OK |
| Payload (skills, demo, docs) uses `text` | Yes | `new-episode`, `new-meme`, `voice-track`, `post-credits`, `video-qa`, `qa-checker`, `assembly-render`, `AGENTS.md`, `projects/demo-episode/script.yaml`, `docs/` all updated; the migrated demo script is asserted equal to the shipped one. | OK |
| UX size / list performance / security advisories | No (no UI) | – | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| Project language not a BCP-47 tag (`English`, `eng`) | Story: "English" only when the project's language is English. `isEnglish` is tested: `eng` is not English, so `text_en` is required – the conservative side. | Question (remark): fine as is. |
| `text_de` on a non-spoken line (sfx or pause) or on a line that is `null` or malformed | The schema refuses any object holding `text_de` with the migration message. A `null` or other non-object goes to zod's normal error. No crash seen in the code path. | None |
| Migration meets a script it cannot rewrite safely (both keys, anchors) | Story: comments and order kept. The migration refuses, leaves the file alone and warns in `update`. | None (tested for both keys) |
| English project with `subtitles: en` on a meme | Existing rule: a meme's subtitles are `spoken` or off. A meme in English therefore uses `spoken`, which shows `text`. | None |
| `text_en` present in an English project | The English cue shows `text`; `text_en` is ignored. Tested (line l02). | None |
| A workspace that skips `update` and edits scripts by hand | The hook and `validate` refuse with the command. | None |

## Remarks
- I did not rerun the full `npm test`; the developer's run is the evidence for that checklist item. The story-relevant files and `typecheck` pass here.

## Verdict
**accepted**

Merge blockers: 0.
