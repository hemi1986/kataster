# Acceptance – ST-057: The board's project list with search, filters and series grouping
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-projects.test.ts tests/board-nav.test.ts` → 18 passed, 0 failed (12 of them in `board-projects.test.ts`) · Preview: none

ST-057 is a task with an acceptance checklist, not Gherkin scenarios. `check-scenarios.ts` reports 0/0 scenarios, which is expected. Each checklist item is traced to a test below. The tests drive the real page module (`packages/cli/src/board/projects.js`, `showProjects()`) with a small fake DOM. No DOM library is installed, so no real browser ran. With no preview, the browser behaviour of history, focus and refresh is checked by reading the code only.

## Scenarios (checklist items)
| Checklist item | Test (`tests/board-projects.test.ts`) | Really checked? | Result |
|---|---|---|---|
| Every project and series, newest activity first (fixture workspace) | "shows every project and series of a fixture workspace, newest activity first" | Yes. It builds a real workspace with `createProject` and `createSeries` and sets mtimes. `productionOverview` feeds the page. Order, kinds, row cells and column headers are asserted as literals. | pass |
| "NACHT" finds title "Nachtschicht" and slug `nachtschicht-e01` | "searches title and slug case-insensitively while typing" | Yes. It checks the pure rows, then types into the real search input. It asserts the hash, the rows and that the input is the same element, so focus is kept. | pass |
| Series filter with 3 episodes shows exactly those 3 | "shows exactly the 3 episodes of a series with the series filter" | Yes, via `listRows`. The fixture has 3 episodes of `drift` plus a foreign episode and planned ones, and exactly the 3 come back. | pass |
| Grouping: episodes under the series, planned as planned, a search hides the planned ones | "groups each episode under its series … hides the planned ones while searching" | Yes. The full order is asserted as a literal list. `q=` and `status=` both hide the planned rows. | pass |
| `#/projects?series=<slug>&group=series` restores filter and grouping after a reload | "restores the series filter and the grouping from the address after a reload, and ignores unknown values" | Yes. `showProjects()` is run from a cold hash. The rows, the select value and the checkbox are asserted. The round-trip of `listHash` and `parseListState` and the ignoring of unknown values are asserted too. | pass |
| No match shows the text, and Reset filters clears search, filters and grouping | "says when no project matches, and Reset filters clears …" | Yes. The button is clicked. The hash is `#/projects`, all rows are back, the checkbox is off and the chip is not pressed. | pass |
| No project: "No projects yet" with a link to the wizard | "says "No projects yet" with a link to the wizard …" | Yes. The only link is `#/new` and there is no table. | pass |
| An unreadable project is a row with its error | "shows an unreadable project as a row with its error" | Yes. The row's class and error text are asserted, and the row is found by search. | pass |

Story Task items beyond the checklist are also covered. Sorting by column header and reversing: "sorts by a column header…". The kind and status filters with "or" inside a filter and "and" between filters, with released projects included: "filters by kind and state…". Per-row columns and the click targets `#/p/…` and `#/s/…`: "shows per row…". Two Task items are not asserted by a test and rest on code reading:
- **Back returns to the list with its filters.** `setState` uses `history.replaceState`, so the entry keeps its state. The test does not assert Back itself.
- **German texts.** Only the English catalog is exercised.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size (1440 px, no sideways scroll down to 1280 px) | yes | A 7-column table in the full-width main area. The CSS wraps the filter bar with flex-wrap. This is not verified in a browser (no preview). | OK, not browser-verified – no fix, the story has no visual scenario |
| Lists fast with realistic data | yes | Filter and sort are in memory. The table is rebuilt per keystroke. `listRows` is about O(n·series). This is fine for hundreds of rows. | OK |
| Command writes its journal entry | no | The list only reads (`/api/production`, `/api/projects`). | n/a |
| Texts from the message catalogs | yes | All UI text goes through `addStrings` in de and en. Both catalogs have the same keys. The story's German strings match: "Noch keine Projekte", "Kein Projekt passt zu diesen Filtern", "Filter zurücksetzen", "Nach Serie gruppieren", "geplant". | OK |
| No personal data in logs | yes | Nothing is logged. | OK |
| Security advisories applied within 48 h | no | No dependency change. | n/a |
| Docs: `docs/board.md` and both board guides describe the list | yes | `board.md` has a new "The project list" section. `board-guide.md` and `board-guide.de.md` have new "Projects" sections. | OK |
| Untrusted input (hash) handling | yes | The hash is parsed with `URLSearchParams` and whitelisted. The `series` value must be a known slug. Text goes through `el(... text:)` and `.value`, not HTML. A 5xx is not possible, since this is client-only and writes nothing. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| A search typed when no filter was active does not redraw the filter bar, so the small **Reset filters** button is missing there until the next full redraw. After clearing the search, a stale button can stay. The no-match panel has its own button. | Story: Reset clears search, filters and grouping. This is not violated. | no fix – cosmetic, the reset exists in the empty state. A later polish could redraw the bar on blur. |
| A freshly created series with no episode has no `lastActivity` and sorts last, though it is the newest thing. | Story: "sorted by last activity, newest first". Series activity is not defined. | question → recommend: no fix now. Series activity is derived from its episodes, and a new series is still easy to find by search. |
| `app.js` `route()` calls `decodeURIComponent(location.hash)`. A pasted link with a broken `%` sequence (`?q=%E0%A4%A`) throws a URIError in the router. | Story: "Unknown values in the hash are ignored." | no fix – the code is shared by every route, not new in ST-057. It is client-side only: no server error, no data exposure, and the board keeps its last view. It only affects a hand-broken link. |
| A pasted `q` with an encoded newline fails the router regex (`.` does not match a newline) and falls back to the Production view. | Same rule as above. | no fix – not producible by the UI (a search input cannot hold a newline). |
| The "Status" column is not sortable, and the story only asks for title, release day and last activity. | Story: sort by title, release day, last activity. | no fix – as specified. |
| The German release column header is "Veröffentlichung" while the story says "release day" (the English header is "Release day"). | none | no fix – it is the same field in both languages. |
| A released series, or a series with all episodes created and nothing left to do, is "Done", never "Released". | Story defines "Veröffentlicht" for projects only. | no fix – consistent with the story. |
| The browser's local date is used for "release day past". This differs from the server's date near midnight and across time zones. | Story: "the rule of the old Released group". | no fix – local use, same as the calendar. |

No merge blockers found. I tried malformed and odd hash values (unknown kind, status, sort, dir and series, a broken percent sequence, a newline) and the same value with other case and spaces. The page never reaches a server route that could fail, and untrusted values are only compared against whitelists or set as text.

## Verdict
accepted with remarks

Findings: blocker 0, major 0, minor 5 (the stale Reset button, the broken-percent link, the newline link, the German header wording, "Back" and German not asserted by a test), question 1 (a new series sorts last). Merge blockers: 0.
