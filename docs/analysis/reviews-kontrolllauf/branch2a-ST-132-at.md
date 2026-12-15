# Acceptance – ST-132: A Short opener is checked by validation
Date: 2026-12-15 · Tests run: `npx vitest run tests/short-opener.test.ts` → 5 passed, 0 failed; `check-scenarios.ts ST-132` → 4/4 covered; `tsc --noEmit` clean; `npm run schema` leaves no diff · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A marked shot on its hook line validates | `ST-132: A marked shot on its hook line validates` (tests/short-opener.test.ts) | Given: timing with "l24" and the opener on a line anchor with a cut and the literal text. Also covers a word start anchor with offset 0, a text that is a run of words (`works ON my (machine)`), and KineticLyrics. Then: asserts three shots resolve. When: calls `resolveStoryboard`, the function `validateProject` calls. It does not go through `validateProject`. | pass (remark R1) |
| An opener that starts on a section is refused | `ST-132: An opener that starts on a section is refused` | Expected text taken as a literal, including the anchor description. Also covers a line offset and a line `end` edge. | pass |
| An opener that does not show its hook line is refused | `ST-132: An opener that does not show its hook line is refused` | Literal full message for "Everything is fine". Also covers missing text and a run of words in the wrong order with KineticLyrics. No case for a partial word. | pass, but see gap G1 |
| An opener that fades in is refused | `ST-132: An opener that fades in is refused` | Dissolve of 0.5 s, literal message `its transition is dissolve.` | pass |
| (unit case in Context) post-credits line | `a line of the post-credits scene is no opener` | Literal message, `songSeconds: 11`. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Journal entry of the command | validate writes none of its own; the story adds no new write | n/a | OK |
| Texts from the message catalogs | Error texts in `ValidationError` | Same pattern as the neighbouring validators (inline English strings). The story fixes the wording. | OK |
| No personal data in logs | Applies | Messages contain only shot ids, line text and anchors. | OK |
| Schema and docs | Applies | `ShotSchema.shortOpener` and `schema/storyboard.schema.json` are in sync. `data-model.md` and the glossary already name the field. | OK |
| Usable at design size / list speed | n/a (`ui: false`, one linear check per shot) | – | n/a |
| Security advisories | n/a to this story | – | n/a |

## Gaps
| ID | Gap | Rule | Severity | Recommendation |
|---|---|---|---|---|
| G1 | The text check accepts partial words. `validateShortOpener` calls `highlightedWords`, and its `wordMatches` accepts a token of 3 or more characters that is only contained in a word. I ran `highlightedWords(["It","works","on","my","machine"], …)`. Text `mac`, `wor` or `works on my mach` marks words, so an opener with such text validates, although it shows no hook line and no run of consecutive words. This violates "the shot's `text` is the hook line's text or a run of consecutive words of it" (story and `data-model.md` line 257). "Compared as highlights are" is spelled out in the story as "case and punctuation ignored, the renderer's handling of parentheses", which does not include substring matching. No test covers it. | Story rule "The line on screen" | blocker (violated rule; untagged: not a security, privacy, authorization, injection, server-error or rule-bypass case) | **Fix now**: for the opener, compare the normalised words exactly (same `wordKey` normalisation, no `includes`), and add a refusal case such as `text: "mac"`. |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| R1: The scenarios say "the stage runner validates the project", but the tests call `resolveStoryboard` directly. The wiring of `songSeconds` in `validate.ts` (only when `postCreditsTiming` exists) is untested here. | Story marks the post-credits case as "a unit case". 10 other tests also call `resolveStoryboard`. | remark (minor) |
| Word anchor with `index` > 0 (mid-line) passes as an opener. | The story allows any word anchor with edge `start` and no offset. | question: is a mid-line word start intended? Default: keep as written. |
| Text with only whitespace or punctuation (`"!!!"`, `"  "`) | Refused by the hook-line check (verified: no marked word). | none |
| `shortOpener: null` or `"yes"` | Zod rejects the shot with a `ValidationError`. No 5xx or crash. | none |
| Transition `cut` with duration 0.5 | Story: "`cut` with the duration 0". Refused with `a cut of 0.5 s`. | none |

## Verdict: not accepted
G1 is a violated story rule with no test. Fix it in this story, then re-review.

Findings: blocker 1, major 0, minor 1, question 1. Merge blockers: 0.
