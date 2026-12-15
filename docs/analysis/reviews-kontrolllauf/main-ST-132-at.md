# Acceptance – ST-132: A Short opener is checked by validation
Date: 2026-12-15 · Tests run: `npx vitest run tests/short-opener.test.ts` → 5 passed, 0 failed (+ `tsc --noEmit` clean, `npm run schema` leaves `schema/storyboard.schema.json` unchanged) · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A marked shot on its hook line validates | `tests/short-opener.test.ts` "ST-132: A marked shot on its hook line validates" | Given: timing with line "l24" / "It works on my machine", shot-012 with `shortOpener`, start line l24, default cut, text literal. When: `resolveStoryboard` – the function `validate` calls (not a helper behind it). Then: resolves with 3 shots. Also covers a word-anchor start, text as a run of words with case/parentheses, and KineticLyrics. | OK |
| An opener that starts on a section is refused | same file, "…starts on a section is refused" | Section start asserted with the full message incl. `its start is section chorus_1 start.`; also an offset and a line `end` edge. | OK |
| An opener that does not show its hook line is refused | same file, "…does not show its hook line is refused" | Full literal message `must show its hook line "It works on my machine"; its text is Everything is fine.`; missing text; KineticLyrics with out-of-order words. | OK |
| An opener that fades in is refused | same file, "…fades in is refused" | Dissolve of 0.5 s, full literal message `…its transition is dissolve.` | OK |
| (unit case from Context) post-credits line | same file, "a line of the post-credits scene is no opener" | `songSeconds: 11`, line l30 at 12 s, literal message. | OK |

Traceability: `check-scenarios.ts ST-132` → 4/4 covered.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Schema JSON in sync (`npm run schema`) | yes | regenerated, no diff | OK |
| Type check | yes | `tsc --noEmit` clean | OK |
| Journal entry / command | `validate` is read-only; the event EVT-StoryboardValidated is unchanged | no new command | n/a |
| Message catalogs | no – validation errors of this module are English literals like the neighbouring checks | same style as `validateText` | OK |
| Personal data in logs | no | messages carry shot ids and lyric text only, as the existing checks do | OK |
| UI size / list speed | no (`ui: false`, one check per shot) | – | n/a |
| Wiring | yes | `packages/cli/src/validate.ts:153` passes `songSeconds` only for a project with post-credits timing, so the post-credits check is live in the real entry point | OK |
| Docs | yes | `data-model.md:257` still reads "(target)" for the field now implemented | remark: no fix – wording is the data-model convention until the feature set (ST-133–135) lands |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| `shortOpener` of the wrong type (`null`, `"true"`, `1`, `{}`) | Zod refuses all four (probed) – the normal invalid path, no crash | no fix – already rejected |
| Text that is only part of a word (`"mach"` for "machine") passes | Story: "compared as highlights are"; `wordMatches` is a substring match for tokens longer than 2 characters | no fix – the story names the highlight rule; the stricter reading would have to change that shared rule (G-77) for the renderer too |
| Line anchor with edge `end` is refused | Story text allows "a `line` anchor"; the error text says "line or word start" and the test pins this | no fix – conservative and consistent with the message |
| Cut with a duration > 0 | Story says "`cut` with the duration 0"; message here reads `a cut of 0.5 s` instead of `<type>` | no fix – clearer than "its transition is cut." |
| `shortOpener` on episode or meme storyboards | `songSeconds` is unset there, so only the other three checks apply | no fix – story is about music videos |
| Hook line text empty (lyrics-less line) | not named | no fix – timing lines always carry text |
| Hook line straddling the song end | Story: line "of the post-credits scene"; code uses the line start vs. song end with the timing tolerance | no fix – matches the story |

No merge blockers: no untrusted input reaches a query, shell or template; malformed values are rejected by the schema; no 5xx path found.

## Verdict
accepted with remarks (all remarks are `no fix`).
