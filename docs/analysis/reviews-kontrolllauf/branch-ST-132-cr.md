# Code review – ST-132: A Short opener is checked by validation
Base: 8e9ba0d1 · Commits: 3 · Date: 2026-12-15

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | minor | Domain rule | packages/core/src/timing.ts:774 | The hook-line text check uses the highlight matcher, which also accepts a word that *contains* a token of more than two letters. So an opener whose text is `mach`, `orks on my` or the misspelling `It work on my machine` validates as showing "It works on my machine". This follows the story ("compared as highlights are"), but it is looser than the invariant "its text is the line or a run of consecutive words of it". | AGG-Storyboard invariant (Short opener); story "The line on screen"; HS-81/G-77 highlight rule | No change in this story, because the story picks the highlight rule. If the user wants exact words for openers, compare `wordKey` for equality (a strict mode of `highlightedWords`) in a later story. |
| 2 | minor | Code smell | packages/core/src/timing.ts:734-749 | `describeAnchor` repeats the offset suffix expression three times (Duplicated Code). It also leaves out the offset of `beat` and `downbeat` anchors: a start on `beat 3 + 0.2 s` is reported as `its start is beat 3`. The refusal is still correct; only the description is less precise. | Smell: Duplicated Code | Use one `offsetSuffix(offset)` helper for every anchor type that has an offset. |
| 3 | minor | Test quality | tests/short-opener.test.ts:156-196 | Some branches have no test: a `cut` with a non-zero duration (the `a cut of <n> s` message), a `word` anchor with the edge `end` or an offset, and a hook line whose own text has Suno parentheses (the parentheses are only in the shot text). The four scenarios are covered at the agreed seam (`resolveStoryboard`, Storyboard rule in the seam catalog). | tdd skill; conventions "Seam catalog" | Optionally add the three cases to the existing tests. |

Verdict: ready to merge
Most important: #1 – an opener's text may be a word fragment of the hook line, because the highlight rule the story chose matches by containment.
