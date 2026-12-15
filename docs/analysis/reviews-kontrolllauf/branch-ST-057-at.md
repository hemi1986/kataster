# Acceptance – ST-057: The board's project list with search, filters and series grouping
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-projects.test.ts` → 12 passed, 0 failed · Preview: none

The story is a task with acceptance criteria and no Gherkin scenarios. `check-scenarios.ts` reports 0/0 scenarios, so I used each checklist item as the scenario. The tests in `tests/board-projects.test.ts` carry no `ST-057:` prefix. That is fine for a task.

## Scenarios
| Scenario (checklist item) | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Every project and series, newest activity first (fixture workspace) | `shows every project and series of a fixture workspace, newest activity first` (tests/board-projects.test.ts) | Yes. It builds a real workspace with `createProject` and `createSeries`, sets file mtimes, and reads it through `productionOverview`. It asserts the order `cat, neon, old, drift`, the kinds and the table headers, and renders through `showProjects`. | passed |
| Search "NACHT" finds "Nachtschicht" and slug `nachtschicht-e01` | `searches title and slug case-insensitively while typing` | Yes. It types through the real `input` handler, asserts the hash `q=NACHT` and exactly the two rows, and checks that the field keeps its place and so its focus. | passed |
| Series filter with 3 episodes shows exactly those 3 | `shows exactly the 3 episodes of a series with the series filter` | Yes. The expected values are literals. | passed |
| Grouping: episodes under their series, planned ones as planned, hidden while searching | `groups each episode under its series with its planned episodes, and hides the planned ones while searching` | Yes. It asserts the full row order including the `planned:` rows, `q=` and `status=` hide them, and the indent is checked. | passed |
| `#/projects?series=<slug>&group=series` restores filter and grouping after a reload | `restores the series filter and the grouping from the address after a reload, and ignores unknown values` | Yes. It opens through `showProjects` with the hash, then asserts the rows, `select.value`, the checkbox, and that unknown values are ignored. The hash round-trip is checked. It does not drive the real `app.js` `route()`; see the first edge case. | passed |
| No match shows the no-match text, and Reset filters clears search, filters and grouping | `says when no project matches, and Reset filters clears …` | Yes. It asserts the text, the empty table, the click on the reset button, the hash `#/projects`, all rows back, the checkbox off and the chip off. | passed |
| Workspace without projects shows "No projects yet" with a link to the wizard | `says "No projects yet" with a link to the wizard …` | Yes. It asserts the text, `href="#/new"` and no table. | passed |
| Unreadable project shows as a row with its error | `shows an unreadable project as a row with its error` | Yes. It asserts the slug and the error text in the row, that search finds it, and that the kind filter hides it. | passed |
| Task bullets not on the checklist: columns and click-through, header sort and reverse, "or"/"and" filters, Released rule | `shows per row …`, `sorts by a column header …`, `filters by kind and state …`, `toggles a kind filter …` | Yes. The expected values are literals, with a fixed `today`. | passed |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size (1440 px, nothing sideways down to 1280 px) | yes | Compact table, `flex-wrap` filter bar, no fixed widths over 260 px. I did not measure it in a browser (no preview). | OK, not measured |
| Lists fast with realistic data | yes | Client-side filter and sort over the two API lists. The table is rebuilt on each keystroke, which is fine for hundreds of rows. | OK |
| Every command writes its journal entry | no | The list reads and never writes. It uses `history.replaceState` only. | n/a |
| Texts from the message catalogs, both languages | yes | `addStrings` has de and en for every key. The `plNext` fallback prints the raw reason, which covers the reasons that carry a command. | OK |
| No personal data in logs | yes | Nothing is logged. | OK |
| Untrusted input reaches HTML unescaped | yes | All text goes through `el(... text:)` or text nodes, and `innerHTML` is only cleared. Slug and error strings are never parsed as HTML. | OK |
| Docs: `docs/board.md` and both board guides describe the list | yes | Sections added in `board.md`, `board-guide.md` and `board-guide.de.md`. | OK |
| Security advisories | n/a | No dependency change. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| A pasted or bookmarked link with a malformed percent escape, e.g. `#/projects?q=%` or `…&series=%E0`: `app.js` `route()` calls `decodeURIComponent(location.hash)` outside any guard and throws a `URIError`. The route never runs and the board stays blank or loading. | Yes. Story: "Reload, Back and a pasted link restore them. Unknown values in the hash are ignored." A broken escape is an unknown value. `listHash` always encodes, so the board's own links are safe. Only hand-edited or truncated links hit it. | **fix now** (major). Guard the decode in `route()` (try/catch, fall back to the raw hash) or ignore the bad query. The `/api` is not involved, so this is not a server-error merge blocker. |
| Search matches across the title/slug boundary. `matches()` tests `(title + ' ' + slug)`, so `q=rain neon` matches "Neon Rain" with slug `neon-rain`, though it is a substring of neither field. | Yes. Story: "Search over title and slug, case-insensitive substring". | **fix now** (major). Test the title and the slug separately. |
| Series row last activity is taken only from the newest episode, so a series with no episodes sorts last under "Last activity" however recently its own files changed. | Not stated. The story says "no new server route unless the last activity is missing there", and `/api/production` gives no series activity. | question. Is that acceptable, or should the series row use its own newest file? Default: accept as is. |
| The artist is shown in the title cell but is not searched. | Story says title and slug. | question, default: leave as is. |
| `kind=series` with grouping on hides the planned episodes, and `kind=episode` shows them. | Story: planned ones are hidden only with search or a state filter. | question, default: leave as is. A planned episode is not a series row. |
| Unreadable series row, and episodes of an unreadable series in grouped mode. | Story: an unreadable project or series is a row with its error. The code handles both: the series row appears under "Not in a series" and its episodes are listed flat. | Only the project row is tested. Remark, no change needed. |
| Language switch and German strings. | n/a | The de catalog mirrors en. The tests run only in en. Remark. |

## Verdict: not accepted
Two edge cases are violated rules that are cheap to fix in this story. The first is the malformed-escape crash of `route()` against "pasted link … unknown values are ignored". The second is the cross-field search match against "substring over title and slug". All 12 tests pass and every checklist item has a real test. Fix both, add a test for each, then re-review.

Findings: blocker 0 · major 2 · minor 2 (the unreadable-series and German-strings remarks) · question 3 · merge blockers 0.
