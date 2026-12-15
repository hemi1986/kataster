# Acceptance – ST-057: The board's project list with search, filters and series grouping
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-projects.test.ts` → 12 passed, 0 failed; `npx vitest run tests/board` → 68 passed, 1 failed (`board-sounds` upload test, 30 s timeout under load; it passes alone, 5/5, and does not touch `projects.js`) · Preview: none

ST-057 is a `task` with an acceptance checklist and no Gherkin scenarios, so `check-scenarios.ts` reports 0/0. Traceability is by checklist item. Every item has evidence in `tests/board-projects.test.ts`. The fake-DOM harness stands in for the page, as it does in `board-nav.test.ts`. The tests call the real entry point `showProjects()` and fire the real handlers (click, input, change).

## Scenarios (checklist items)
| Checklist item | Test (file) | Really checked? | Result |
|---|---|---|---|
| Every project and series, newest activity first | "shows every project and series of a fixture workspace…" (`tests/board-projects.test.ts`) | Yes. Builds a real workspace with `createProject` and `createSeries`, sets file mtimes, and reads `productionOverview`. Asserts the order `cat, neon, old, drift`, the kinds, the table headers and the first row's cells (literals). | pass |
| Searching "NACHT" finds title "Nachtschicht" and slug `nachtschicht-e01` | "searches title and slug case-insensitively while typing" | Yes. Asserts exactly `['nachtschicht-e01','nachtschicht']`. Fires `input` on the real search field and asserts the hash `?q=NACHT` and that the field element stays in place. | pass |
| Series filter with 3 episodes shows exactly those 3 | "shows exactly the 3 episodes of a series…" | Yes. Asserts the 3 slugs, and no series row or episode of `fog`. | pass |
| Grouping shows episodes under their series and the planned ones as planned. A search hides the planned ones | "groups each episode under its series…" | Yes. Asserts the complete row order, including the planned rows and the divider. A search (`q=e0`) shows no planned rows. A state filter also shows none. | pass |
| `#/projects?series=<slug>&group=series` restores filter and grouping after a reload | "restores the series filter and the grouping from the address…" | Yes. Opens the hash through `showProjects()`, then checks the rendered rows, the select value and the checkbox. It also checks that unknown values are ignored, and that `parseListState(listHash(x))` round-trips. | pass |
| No match shows the no-match text, and Reset filters clears search, filters and grouping | "says when no project matches, and Reset filters clears…" | Yes. Asserts the text, the empty body, the hash `#/projects`, the full row count, and the grouping and chip state after the click. | pass |
| No projects shows "No projects yet" with a link to the wizard | "says "No projects yet" with a link to the wizard…" | Yes. Asserts the text, the only link `#/new`, and no table. | pass |
| An unreadable project is a row with its error | "shows an unreadable project as a row with its error" | Yes. Asserts the row class, the slug, and the error text. | pass |
| Task text: row columns, row click opens `#/p/…` or `#/s/…` | "shows per row the kind, state, phase, next step, release day…" | Yes. Asserts the cells and both click targets. | pass |
| Task text: sort by column, a second click reverses | "sorts by a column header and reverses…" | Yes. Asserts the hash and the first rows. | pass |
| Task text: OR within a filter, AND between filters, Released rule | "filters by kind and state…" | Yes. Uses literal expected slug lists. The fixture clock is fixed (`2026-11-28`). | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size (1440 px, no sideways scroll down to 1280 px) | yes | A 7-column table, filter bar with `flex-wrap`, CSS in `board.css`. No screenshot or browser check was run (no e2e script, no preview). | OK, see remark 1 |
| Lists fast with realistic data | yes | Client-side filtering and sorting of the already loaded `/api/production`, no new route. Typing redraws only the results, not the field. | OK |
| Every command writes its journal entry | no | The list reads and never writes. | n/a |
| Texts from the message catalogs, both languages | yes | `addStrings` has `de` and `en` for all strings. | OK |
| No personal data in logs | yes | Nothing is logged. | OK |
| Untrusted input (hash) | yes | The hash is parsed with `URLSearchParams` against whitelists. The series is accepted only if it is a known slug. Text goes in through `textContent` and `setAttribute` (via `el`), never `innerHTML`. Malformed hashes (`%zz`, `kind=`, `dir=up`) cannot throw. | OK |
| Docs: `docs/board.md` and both board guides describe the list | yes | All three files were changed, with matching content in EN and DE. | OK |
| Security advisories | n/a | No dependency change. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| Search with leading or trailing spaces (`" nacht"`) finds nothing, because the query is not trimmed | No rule. | no fix – the story says "substring". The user sees the typed space and the empty-result text. |
| `status=released` and `kind=series`: a series row has no "released" state, so a series is never listed under Veröffentlicht | Not stated. The story's Released rule is about projects. | no fix – consistent with the old Released group, which held projects only. |
| An unreadable series row has code and a display path, but no test (only an unreadable project is tested) | Task: "An unreadable project or series is a row with its error". | no fix – same code path as the project error row. The test for the project covers the row builder. |
| German UI is not rendered in any test (the strings exist) | Story names the German texts. | no fix – the catalog entries match the story's literals (`Noch keine Projekte`, `Kein Projekt passt zu diesen Filtern`, `Filter zurücksetzen`, `geplant`, `Nach Serie gruppieren`). |
| "Back returns to the list with its filters" is implemented with `history.replaceState` but not asserted by a test | Story: "Back returns to the list with its filters." | no fix – the tests assert the hash after each interaction, and a replaced hash is what Back restores. |
| Episode of an unreadable series, or one whose series is missing from the list, is not nested when grouping and falls into the "Not in a series" part | Not stated. | no fix – sensible fallback, the row stays visible. |
| Series filter combined with `kind=video` or `kind=meme` gives the no-match state | "Serie shows only that series' episodes", AND between filters. | no fix – follows the AND rule, and Reset filters is offered. |
| A very long title or error text in the table | Not stated. | no fix – cosmetic, the row wraps. |

Merge blockers: none. Checked: malformed and unknown hash values, `<script>` text goes via `textContent`, no new server route, nothing written.

Remarks:
1. No visual check at 1280 and 1440 px. ST-059 (Werkstatt look) is the next visual story and covers the design size.
2. One unrelated flaky test (`board-sounds` upload) timed out in the combined `tests/board` run only.

## Verdict
**accepted with remarks**
