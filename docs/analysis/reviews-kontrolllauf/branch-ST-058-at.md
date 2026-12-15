# Acceptance – ST-058: The board's contact sheet shows each shot's keyframe
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-contact-sheet.test.ts` → 8 passed, 0 failed; `npx vitest run tests/board` → 80 passed (11 files) · Preview: none

The story is a chore with four acceptance criteria and no Gherkin scenarios. `check-scenarios.ts` reports 0/0 scenarios. I checked each criterion and each Task line against the tests instead.

## Scenarios (acceptance criteria)
| Criterion | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| 3 shots, keyframe for shot-002: 3 cards, only shot-002 has an image | `tests/board-contact-sheet.test.ts` – "lists every shot in playing order…" (read model), "draws one card per shot…" (tab), "is served at the project route…" (HTTP route) | Yes. The storyboard is the demo project cut to 3 shots, with a keyframe file for shot-002 only. The test calls the real read function and the real `/api/production/projects/demo/contact-sheet` route. It asserts card ids and order, and the keyframe path `[undefined, shot-002.png, undefined]`. The tab test asserts exactly 1 `<img>`, a placeholder with the source, and `0:04.0–0:08.5`. The keyframe is fetched through `/files/demo/...` and returns 200. | OK |
| A keyframe filed after the page loaded shows after Refresh, with no new `contact-sheet` run | "shows a keyframe filed later on the next read…" | Yes. The first read has no keyframe. The file is then written and a second read gives `[false,false,true]`. The route builds on every request with no cache. | OK |
| No `storyboard.yaml`: no grid, no error | "has no grid and no error for a project without storyboard.yaml" and the tab test | Yes. The result is `{status:'none'}` and the tab shows "No storyboard yet". | OK |
| Invalid storyboard shows its validation error in the tab | "shows the validation error of an invalid storyboard…" and the tab test | Yes. The section is changed to `bridge_9`, the status is `invalid`, and the message contains `bridge_9`. The tab test asserts no `.sheet` grid and that the error text shows. | OK |

Task lines not in the criteria:
- The SVG is removed from the production view. This is asserted in the route test. `productionDetail` has no `contactSheet`, and `production.js` no longer contains `contact-sheet.svg`.
- The click on a keyframe opens it full size: an `<a href target=_blank>` around the image, asserted.
- The tab sits in the project page's `viewTabs`.
- The "4 to 6 cards per row at 1280–1440" requirement is CSS only. It is not tested, and a browser test is out of scope for the criteria. By calculation, `minmax(220px,1fr)` with main padding of 28px gives 5 cards at 1280 px and 5 at 1440 px. That is within 4–6.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at design size (1280–1440 px) | yes | `.sheet` grid at full width, about 5 cards per row by the CSS calculation | OK (not run in a browser, no preview) |
| Lists fast with realistic data | yes | One `validateProject` call, and one `stat` per shot in parallel. No cache needed. | OK |
| Journal entry for commands | no | Read-only route, no command. Validation runs with `write:false`, so nothing is written. | n/a |
| Texts from the message catalogs | yes | `addStrings` with de and en in `contact-sheet.js` and `lib.js`. Strings that were no longer used were removed from `production.js`. | OK |
| No personal data in logs | yes | No logging added. | OK |
| Consumers take the resolved storyboard (conventions) | yes | The data comes from `validateProject(...).resolved`. | OK |
| Docs and gap register for the changed target (RM-ContactSheet) | yes | Story criteria ticked. `docs/domain` has no change in the diff. The domain model still lists the as-is SVG, but the story did not require updating it. | OK (remark) |
| Security advisories | no | No dependency change. | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| Unknown slug or path-like slug on the new route | Handled. `workspaceDir` answers 400, which is tested for `nope`. Shot ids come from the validated `shot-NNN` pattern, so there is no path traversal into the keyframe path. | none |
| Malformed or unreadable `storyboard.yaml` (non-`ValidationError`) | Caught. The result is `invalid` with the message and `details: []`, so there is no 5xx. | none |
| Keyframe directory contains a folder named `shot-001.png`, or a zero-byte file | `isFile()` is checked. A zero-byte file would show a broken image. That is the same as the rest of the board. | question (low): not needed |
| Storyboard with a keyframe attempt only in `assets/keyframes/attempts/` (not accepted yet) | The story names only `assets/keyframes/<shot>.png`. The placeholder is shown, which is correct per the Task. | none |
| Chained shots use `chain/<shot>-start.png` and no keyframe of their own | Not covered. The placeholder with the source shows. | question: the product owner may later want the chain start frame on the card; the story says only `<shot>.png` |
| Very long description or on-screen text | `overflow-wrap:anywhere` and `min-width:0` are set. | none |
| Tab for a project with no storyboard | The Task allows the "No storyboard yet" text. The tab is always shown. | none |
| Language | de and en strings exist. Source labels are translated. | none |

Merge blockers: none. I tried malformed storyboards, an unknown slug and a missing file, and none gave a 5xx. The error message of a non-validation failure is shown unsanitised. The board is local and single-user, and no personal data is involved.

## Verdict
**accepted**

Counts: blocker 0, major 0, minor 0, question 2 (the low one on zero-byte files, and the chained start frame). Merge blockers: 0.
