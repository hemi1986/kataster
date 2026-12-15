# Acceptance – ST-058: The board's contact sheet shows each shot's keyframe
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-contact-sheet.test.ts` → 8 passed, 0 failed (`tsc --noEmit` clean) · Preview: none

The story is a chore with acceptance criteria and no Gherkin scenarios. `check-scenarios.ts` reports 0/0 scenarios, so traceability is by criterion. The test file has no `ST-058:` titles, which is not needed for a chore. Each criterion has a test.

## Scenarios (acceptance criteria and task points)
| Criterion | Test (file) | Really checked? | Result |
|---|---|---|---|
| 3 shots, keyframe for shot-002 → 3 cards, only shot-002 has an image | `tests/board-contact-sheet.test.ts` "lists every shot in playing order…" and "draws one card per shot…" | Yes. Given: a temp workspace with 3 shots from the demo storyboard, plus `assets/keyframes/shot-002.png`. When: the read model `contactSheet(dir)`. Then: card ids and order are literals, keyframe paths are `[undefined, 'assets/keyframes/shot-002.png', undefined]`, and the fields (source, section, start, text) are checked. The tab module test checks 3 `sheet-card`s, exactly 1 `IMG`, the `/files/demo/...` src, the link to the full-size image (`target=_blank`) and the placeholder showing the source. | pass |
| A keyframe filed after the page loaded shows after Refresh, with no `contact-sheet` run | "shows a keyframe filed later on the next read…" | Yes. It reads once with no keyframe, files one, reads again and expects `[false,false,true]`. The route builds on every request. `refresh()` in `app.js` re-runs the route, so the tab reloads. Only the server read is tested, not the click on Refresh. The criterion allows "test or by hand". | pass |
| No `storyboard.yaml` → no grid, no error | "has no grid and no error…" and tab test "says there is no storyboard yet…" | Yes. The result is `{status:'none'}` and the tab shows "No storyboard yet". The task allows this wording. | pass |
| Invalid storyboard → validation error in the tab | "shows the validation error of an invalid storyboard…" and the tab test | Yes. An unknown section `bridge_9` gives `status:'invalid'` with the text in the payload. The tab test asserts that no `.sheet` grid is drawn and that the detail line is shown. | pass |
| Task: data comes from `validateProject`, keyframes through the project file route, SVG removed from production view | "is served at the project route, and the production view no longer embeds the SVG" | Yes. It checks route 200, 3 cards, `/files/demo/assets/keyframes/shot-002.png` returns 200, an unknown slug returns 400, `productionDetail` has no `contactSheet`, and `production.js` no longer contains `contact-sheet.svg`. The read model calls `validateProject(..., {write:false})`, so it has no side effect. | pass |
| Task: tab of the project page | "opens as a tab of the project page" | Yes. The active tab is "Contact sheet" and one card is drawn. | pass |
| Task: 4–6 cards per row at 1280–1440 px, full width | none (CSS only) | Not verifiable by test. `.sheet` is `repeat(auto-fill, minmax(220px,1fr))`, which gives about 4–5 columns in that range by calculation. There is no preview and nobody has checked it in a browser. | pass, see remark 1 |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at design size | yes | Grid CSS as above. `aspect-ratio 16/9`, `object-fit: contain`, and long text wraps (`overflow-wrap:anywhere`). | OK (calculation only) |
| Lists fast with realistic data | yes | The read model does one `stat` per shot, in parallel. Images use `loading="lazy"`. `validateProject` runs once per request, with no write. | OK |
| Journal entry per command | no | Read route only, no command. | n/a |
| Texts from the message catalogs | yes | New strings are in `addStrings` for both de and en. The tab label and source names are translated. | OK |
| No personal data in logs | yes | Nothing is logged. | OK |
| Security: slug handling, file serving | yes | The slug is checked against `SLUG` and the project list (unknown → 400). The keyframe path is built from the shot id, which the schema constrains to `shot-NNN`. Files are served by the existing file route. The UI builds nodes with `el(..., {text})`, so there is no HTML injection from shot text or the error. | OK |
| Docs | yes | `docs/board.md` describes the tab. The story criteria are ticked. | OK |
| Critical advisories | n/a | No dependency change. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? | Recommendation |
|---|---|---|
| Keyframe filed as `.jpg`/`.webp`, or as a symlink | The story names only `<shot>.png`. | no fix – matches the story. A symlink is handled by the existing file route. |
| Project with `storyboard.yaml` but no `timing.json` yet, or broken YAML | None. The result is `invalid` with the message, no 5xx, no crash. | no fix – the user sees why. The label "not valid" is a little imprecise for a missing earlier stage. |
| Error text containing absolute paths | None. The board is local. | no fix |
| Shot with a keyframe replaced in place | `?v=<mtime>` busts the cache. | covered |
| Episode project and a series | The same `validateProject` is used. | no fix – nothing needed |
| Very many shots (100+) | Lazy images and a parallel `stat`, so it should be fine. | question – no fix needed unless it feels slow |
| German UI | Strings exist for both. The tab label stays "Contact Sheet" in German (a glossary term). | no fix |

Merge blockers: none. Tried: unknown slug, missing storyboard, invalid storyboard, broken input to the read route (GET only, so no body). No 5xx path found.

## Remarks
1. The "4 to 6 cards per row at 1280–1440 px" layout was not looked at in a browser. This is minor: no fix – the CSS is plain, and a visual check belongs to ST-059's look pass.

## Verdict
**accepted with remarks**

Findings: blocker 0 · major 0 · minor 1 · question 0 · merge blockers 0
