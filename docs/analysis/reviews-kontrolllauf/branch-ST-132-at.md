# Acceptance – ST-132: A Short opener is checked by validation
Date: 2026-12-15 · Tests run: `npx vitest run tests/short-opener.test.ts` → 5 passed, 0 failed (4 scenario tests + the post-credits unit case); `npx vitest run tests/storyboard-characterization.test.ts tests/timing.test.ts` → 18 passed; `tsc --noEmit` clean; `npm run schema` leaves `schema/storyboard.schema.json` unchanged (in sync) · Preview: none

`check-scenarios.ts ST-132`: 4/4 scenarios covered.

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A marked shot on its hook line validates | `ST-132: A marked shot on its hook line validates` (tests/short-opener.test.ts) | Given: timing with line `l24` "It works on my machine", shot-012 marked, line start, default cut, same text – built through `StoryboardSchema.parse`. When: `resolveStoryboard`, the one function `validateProject` calls (the repo's other storyboard tests enter the same way). Then: three shots resolved. Also checks the word-anchor variant, text as a run of words with case/parentheses, and KineticLyrics. | pass |
| An opener that starts on a section is refused | `ST-132: An opener that starts on a section is refused` | Section start refused with the full message incl. `its start is section chorus_1 start.`; offset 0.5 and edge `end` refused too. | pass |
| An opener that does not show its hook line is refused | `ST-132: An opener that does not show its hook line is refused` | Literal message with the hook line and "Everything is fine"; missing text; KineticLyrics with the words reordered. | pass |
| An opener that fades in is refused | `ST-132: An opener that fades in is refused` | Dissolve 0.5 s → literal `…must start with a hard cut; its transition is dissolve.` | pass |
| (story rule) Post-credits line is no opener | `a line of the post-credits scene is no opener` (same file; the story calls it "a unit case", no scenario title) | Merged-timing shape simulated with `songSeconds: 11`; literal message asserted. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Schema contract (`npm run schema`) | yes | `shortOpener` in `ShotSchema`, `schema/storyboard.schema.json` regenerated and identical | OK |
| Texts from the message catalogs | n/a | Validation errors in core are literal English strings like every neighbouring check | OK |
| Journal entry per command | n/a | Validation writes no new entry; `EVT-StoryboardValidated` unchanged | OK |
| No personal data in logs | yes | Messages carry shot ids, anchors and the lyric line text only (a project artefact, same as `validateText`) | OK |
| Input handling (malformed / wrong type) | yes | `shortOpener: "yes"` or `null` is refused by Zod before resolution; an unknown hook line gives the existing `ValidationError`; cue-edge line anchors are refused by the start-edge check. No 5xx/crash path found. | OK |
| Lists fast, design size, advisories | n/a | no UI, no list, no dependency change | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| A hook line in a non-Latin script (Cyrillic, CJK, Arabic …) can never validate as an opener. The comparison goes through `wordKey`, which keeps only `a-z0-9äöüß`; for "Привет мир" or "今日は晴れ" the shot text has no tokens, `highlightedWords` returns all `false`, and validation fails with `must show its hook line "Привет мир"; its text is Привет мир.` – the text equals the hook line. Probed with `displayWords` / `highlightedWords`. | Yes: `docs/product/vision.md` "a project's content is in the language the project sets, any language"; the story's rule is "show the hook line", which identical text satisfies. | **fix now** (major). Conservative fix inside `validateShortOpener` only (do not change the shared highlight rule and the renderer): when the key of the hook line's words is empty, or in general, also accept a case-insensitive comparison of the display words as an exact run; or make the key Unicode-aware (`\p{L}\p{N}`) in the one shared function and let the highlights follow. Add a test with a non-Latin line. |
| A shot text that is a fragment of a word passes: the hook rule inherits the highlight rule's substring match for tokens longer than 2 characters (text "wor" or "chin" matches "works" / "machine"). | The story says "compared as highlights are", so consistent with it. | question: accept as is (same rule as highlights, G-77) or require whole words for openers? Default: accept. |
| `transition: { type: cut, duration: 0.5 }` is refused with `its transition is a cut of 0.5 s.` | Story rule "cut with the duration 0"; the message text for this variant is not specified. | remark (minor), no change needed. |
| Opener on a meme, a short episode or an internal project | `events.yaml` rules: "an opener it marks is still checked" – holds, the check runs for every marked shot independent of kind. | none |
| Two openers on the same line, fewer than three openers | Out of scope (ST-133). | none |

## Verdict
**not accepted** – the four scenarios and the post-credits case are covered by real tests and all pass, but a project whose song is in a non-Latin script cannot validate any Short opener, which contradicts the vision's "any language" and has no workaround for the user. One fix pass on the row marked **fix now**; no merge blocker.

Findings: blocker 0, major 1, minor 1, question 1. Merge blockers: 0.
