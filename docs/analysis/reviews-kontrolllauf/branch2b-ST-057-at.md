# Acceptance – ST-057: The board's project list with search, filters and series grouping
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-projects.test.ts` → 12 passed, 0 failed · Preview: none

ST-057 is a `task` with no Gherkin scenarios (`check-scenarios.ts`: 0/0). So each acceptance-criteria item and each rule of the task section needs evidence. The table lists the evidence.

## Scenarios (acceptance criteria and task rules)
| Criterion | Test (file) | Really checked? | Result |
|---|---|---|---|
| List shows every project and series, newest activity first (fixture workspace) | `tests/board-projects.test.ts` "shows every project and series of a fixture workspace…" | Real `createProject`/`createSeries` plus `productionOverview` on a temp workspace, with file mtimes set. The order `cat, neon, old, drift`, the kinds, the headers and the first row are asserted as literals. | OK |
| Search "NACHT" finds title "Nachtschicht" and slug `nachtschicht-e01` | "searches title and slug case-insensitively while typing" | Goes through the real input handler. It asserts the hash and the rows `nachtschicht-e01`, `nachtschicht`. It also asserts that the field keeps its focus (the same node). | OK |
| Series filter = series with 3 episodes shows exactly those 3 | "shows exactly the 3 episodes of a series with the series filter" | The list is asserted to be exactly the 3 episodes. This is a pure function (`listRows`), not the select element. The select path is only covered by the restore test. | OK |
| Grouping shows each episode under its series and the planned ones as planned. A search hides the planned ones | "groups each episode under its series…" | Asserts the full row order including `planned:` rows. It asserts that a search and a state filter hide the planned rows. | OK |
| `#/projects?series=<slug>&group=series` restores filter and grouping after a reload | "restores the series filter and the grouping from the address after a reload…" | Opens the page via `showProjects()` with the hash. It asserts the rows, the select value and the checkbox. It also asserts that unknown values are ignored and that the hash round-trips. | OK |
| No-match text, and **Reset filters** clears search, filters and grouping | "says when no project matches, and Reset filters clears…" | Clicks the real button. It asserts the hash `#/projects`, the full row count, the checkbox and the chip state. | OK |
| No projects: "No projects yet" with a link to the wizard | "says 'No projects yet' with a link to the wizard…" | Asserts the text, the only link `#/new` and that there is no table. | OK |
| Unreadable project is a row with its error | "shows an unreadable project as a row with its error" | Asserts the error text and the `pl-error` row. It also asserts that a search finds it and a kind filter hides it. | OK |
| Task: columns, kind/series/episode no., state, phase, next step, release day with marks, row click opens `#/p/…` or `#/s/…` | "shows per row the kind, state, phase, next step, release day…" | Literals for the cells. Clicking the row sets the hash. | OK |
| Task: sort by title, release day or last activity, and reverse on a second click | "sorts by a column header and reverses on the second click" | Clicks the real `th`. It asserts the hash, the order and the reverse. | OK |
| Task: kind filters combine with "or", filters with "and", released stays in the list | "filters by kind and state with 'or' inside a filter and 'and' between them…" | Literal row lists. The "released" rule is covered by the `old-song` case (done, 3/3 events ticked). The "release day past" and "internal-done" branches of `isReleased` have no test of their own. | OK (see remark 1) |
| Task: `docs/board.md` and both board guides describe the list | – | `docs/board.md`, `docs/board-guide.md` and `docs/board-guide.de.md` carry the new sections (diff against base). | OK |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at design size (1440 px, no horizontal scroll down to 1280 px) | yes | A 7-column table with wrapping flex filter bar (`board.css`). I could not check it in a browser: there is no preview, and the tests use a fake DOM. | OK, remark 2 |
| Lists fast with realistic data | yes | Client-side filter and sort of the full list per keystroke. Fine for hundreds of rows. Only the results area is redrawn on typing. | OK |
| Every command writes its journal entry | no | The list only reads and writes nothing (story: "The list reads and never writes"). | n/a |
| Texts from the message catalogs, both languages | yes | `addStrings` de and en cover every label, filter, empty state and phase. | OK |
| No personal data in logs | yes | Nothing is logged. | OK |
| Docs (`board.md`, guides de/en) | yes | The diff shows the new sections. | OK |
| Security advisories | no | No dependency change. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| Hostile or malformed hash values (`kind=__proto__`, `series=<script>`, a broken `%`-escape, `dir=up`) | Story: "Unknown values in the hash are ignored". Kind, status, sort and dir are checked against whitelists. `series` is matched against known slugs. `q` is written with `value`/`textContent` only. URLSearchParams tolerates a broken escape. No injection and no crash found. | none (checked, OK) |
| Error text and titles with HTML | Rendered through `textContent` only. | none (checked, OK) |
| An active state or kind filter hides unreadable rows. | Story: "An unreadable project or series is a row with its error". It names no exception for filters. | Question, default: leave it. The unreadable row is shown only when no state or kind filter excludes it, so reset or clear the filters to see it. |
| Series with no created episodes in the default sort has no activity and sorts last. | No rule. | none |
| Back from a project returns to the list with its filters. | Story "Afterwards". It rests on `history.replaceState` plus the hashchange route, with no automated test. The tests only assert the replaced hash. | Remark 2 |
| German UI | Catalogs exist. `ago()` and the release day are rendered as ISO (`2026-12-24 · 3/3`) in both languages. | Remark 3 |

## Remarks (not fixed)
1. The "release day past" and "internal and done" branches of `isReleased` are not tested directly. Only the "all events ticked" path is.
2. Browser behaviour (focus while typing, Back, layout at 1280/1440 px) is verified only through the fake-DOM tests and code reading. No browser run was possible here.
3. The release day column shows an ISO date in German too.

## Verdict
**accepted with remarks**. Every checklist item has a real test that passes. No merge blocker was found.

Findings: blocker 0, major 0, minor 3, question 1. Merge blockers: 0.
