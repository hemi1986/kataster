# Acceptance – ST-132: A Short opener is checked by validation
Date: 2026-12-15 · Tests run: `npx vitest run tests/short-opener.test.ts` → 5 passed, 0 failed (4 scenario tests plus the post-credits unit case); `check-scenarios.ts ST-132` → 4/4 covered; `tsc --noEmit` clean · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A marked shot on its hook line validates | `ST-132: A marked shot on its hook line validates` (tests/short-opener.test.ts) | Given: line l24 with the text, shot-012 `shortOpener`, line start, default cut, text. When: `resolveStoryboard`, the function `validateProject` calls. Then: resolves to 3 shots. It also covers a word-anchor start, a run with case and parentheses, and KineticLyrics. | OK |
| An opener that starts on a section is refused | `ST-132: An opener that starts on a section is refused` | The section anchor is set up and the full message is asserted. It also covers a line offset and the end edge. | OK |
| An opener that does not show its hook line is refused | `ST-132: An opener that does not show its hook line is refused` | The full message with the literals is asserted, plus missing text and a KineticLyrics shot with the words reordered. | OK |
| An opener that fades in is refused | `ST-132: An opener that fades in is refused` | A dissolve of 0.5 s is set up and the full message is asserted. | OK |
| (Context rule) post-credits line | `a line of the post-credits scene is no opener` | A unit case, as the story says. The message is asserted. | OK |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Schema contract regenerated (`npm run schema`) | yes | `shortOpener` is in `schema/storyboard.schema.json` | OK |
| Domain docs (data model, glossary, events) | yes | The Short opener is already described | OK |
| Journal entry / event | yes | No new command. `validateProject` is unchanged. | OK |
| Texts from message catalogs | n/a | Validation errors are literals in core, like the neighbouring checks. The story fixes the wording. | OK |
| UI, list performance, personal data in logs | n/a | No UI. The messages carry shot ids and lyric text only. | OK |
| Rule: "text is the line or a run of consecutive words of it" | yes | Violated by partial words, see the first edge case | **gap** |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| A partial word passes as the shown text. The check reuses `highlightedWords`, which also accepts a token of more than 2 characters that is a substring of a word. I ran it against "It works on my machine": "mach" and "works on my mach" both validate. | Yes. Story and invariant: "its text is the line or a run of consecutive words of it". A truncated word is not a run of words, so frame 0 can show a broken line. **merge-blocker: rule-bypass** | **Fix now**, with the conservative fix: for the opener check, compare the shown words to the hook words by exact equality of the normalised key (case and punctuation ignored, parentheses dropped). Add the case to the existing "does not show its hook line" test. |
| A cut with a duration above 0 (`cut`, 0.5 s) | Yes. The story requires a cut with the duration 0. It is refused, and the message reads "a cut of 0.5 s" instead of "<type>". That is defensible. | Remark: none needed. |
| A hook line of the post-credits scene, reached through a word anchor | Handled. The check uses the word anchor's line. | none |
| The opener's text is wider than the hook line (extra words, "It works on my machine tonight") | Refused, which is correct. | none |
| A hook line text of only punctuation, or an empty hook text | No rule. Such a line cannot match, so the opener is refused. | Question: not relevant for real lyrics. |
| `shortOpener: null` or a string in storyboard.yaml | Rejected by the Zod schema as an invalid file. That is the existing path, with no crash. | none |
| An episode or a project without a post-credits scene | `songSeconds` is unset, so there is no post-credits check. That is correct. | none |

## Verdict
**not accepted.** All 4 scenarios have real tests and they pass. One merge blocker: the shown-text check accepts a partial word (`rule-bypass`).

Findings: blocker 1 (the merge blocker above, a violated rule), major 0, minor 0, question 0 · merge blockers 1.
