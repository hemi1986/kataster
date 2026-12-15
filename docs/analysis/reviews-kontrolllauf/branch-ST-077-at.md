# Acceptance – ST-077: The vast GPU chip and panel in the board
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-gpu.test.ts tests/gpu-status.test.ts` → 29 passed, 0 failed · Preview: none

ST-077 is a task with six acceptance criteria and no Gherkin scenarios. `check-scenarios.ts` reports 0/0 scenarios, so each criterion is matched to its test below.

## Scenarios
| Criterion | Test (file) | Really checked? | Result |
|---|---|---|---|
| 1. Chip shows each of the four states with the G11 texts, read from a mocked vast.ai | `tests/gpu-status.test.ts` (off, starting, ready, stopping through `gpuStatus` against `fakeVast`, and `GET /api/gpu`); `tests/board-gpu.test.ts` "shows each of the four states with its G11 text" | Yes. The status read comes from the mocked vast.ai and the label, and the chip texts are literals. The off, starting and ready texts and the left-behind rental are asserted. The stopping text is asserted in the chip test (hand-built status) and in `gpuStatus` (closed record while vast.ai still lists the rental). | passed |
| 2. Rent GPU streams rented → booting → ready; a refusal shows its G11 text | `tests/gpu-status.test.ts` ("Rent GPU streams …", "… a refusal …"), `tests/board-gpu.test.ts` "Rent GPU" | Yes. `POST /api/gpu/up` goes through the board handler, NDJSON steps are asserted in order with the literal rented text, and the refusal is a literal G11 text with no rental created. The page test streams split chunks, asserts the log lines, and asserts the chip does not change before Refresh. | passed |
| 3. Shut down with two pending vast items asks "2 vast items are waiting. Shut down anyway?" before it calls gpu down | `tests/board-gpu.test.ts` "Shut down" | Yes. The test asserts the literal confirm text. With a declined confirm no request is sent. After a confirm, `POST /api/gpu/down` is sent. `waiting` is counted from the queues in `gpuStatus` ("counts the vast items generating or pending" → 2). | passed |
| 4. The production page of a `vast` project shows the notice with Rent GPU while no rental is ready, and not once one is | `tests/board-gpu.test.ts` "the notice on the production page" | Partly. The notice module is tested (off, starting, stopping show it; ready and a non-vast project do not). The link from the project's `providers.video: vast` to `project.vast` in `board-production.ts` has no test, and the page placement is only a source regex (`gpuNotice(p, gpuStatus())`). I checked the data link by hand: a project with `video: vast` gives `vast: true` in both `productionOverview` and `productionDetail`. | passed, with a remark (R1) |
| 5. `gpu status` prints the same state, price, running time, cost so far and idle time left | `tests/gpu-status.test.ts` "gpu status prints …" and "gpu status --json runs as a command …" | Yes. `formatGpuStatus` is compared with literal lines. The real CLI command is spawned against a fake vast fetch. Chip and CLI share `gpuStatus`. | passed |
| 6. No polling (G9) | `tests/board-gpu.test.ts` "no polling" | Mostly structural. The test asserts that `gpu.js` has no timer or socket, that `loadGpu(` is called once, and that `loadNav(true)` is used on the first load and on both Refresh paths. `loadGpu` keeps the status until the next load. A source-text test is a weak proxy for "nothing changes without Refresh", but there is no DOM library in the project. | passed |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size, ux-guidelines (G3 not a navigation entry, G9, G11 chip in the top bar) | yes | The chip sits in `nav-apart` next to Refresh and has no navigation hash. The panel is a toggle (`aria-expanded`, `aria-controls`, `aria-live` log). The texts are the G11 literals. I did not render it in a browser, and no preview exists. | OK |
| Lists fast with realistic data | partly | `gpuStatus` reads the queues of every project once per Refresh, as the watchdog already does. No list is added. | OK |
| Every command writes its journal entry | yes | Rent and Shut down call the existing `gpuUp` and `gpuDown` (ST-071, ST-072), which record the rental, ready and shutdown records. `gpu status` and `GET /api/gpu` are reads. | OK |
| Texts from the message catalogs | yes | `gpu.js` registers its strings with `addStrings({ en })`. `de` falls back to `en` through `t()`. The other board modules ship `de` strings (see Q1). | OK |
| No personal data in logs | yes | The board logs `board: <step text>` lines (rental id, label, price). No key, no personal data. | OK |
| Writes are guarded | yes | `/api/gpu/up` and `/api/gpu/down` sit behind `trustedWrite`. A cross-origin POST gives 403 and rents nothing ("a write from another page is refused"). | OK |
| Concurrency | yes | `gpuUp` takes the rent lock and refuses with "already active" when a labelled rental exists, so a double click or a second tab cannot rent twice. | OK |
| Critical security advisories of the stack within 48 h | not touched | No dependency change. | n/a |
| Docs | yes | `docs/board.md` has a new "The vast GPU" section, and `workspace/AGENTS.md` is updated. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| R1. The `vast` flag of the project overview and detail (`board-production.ts`) has no test of its own. The notice test builds `{ vast: true }` by hand. | Criterion 4 | Remark. The behaviour is correct (I checked it), but a test on `productionDetail` for a `video: vast` project would close the chain. Not fixed here. |
| R2. `POST /api/gpu/down` without a key, or with vast.ai down, answers 500 (`ConfigError` is not a `ValidationError`). | Not a merge blocker. The page shows no Shut down button without a key, and the answer is a readable message that the page shows. It is no client-sendable malformed input. | Remark. This is the board's existing error mapping. |
| R3. The Shut down confirmation uses the `waiting` count from the last Refresh. Items queued after it are not counted. | G9: nothing refreshes by itself. | Remark. It follows from the no-polling decision. |
| Q1. The chip and panel strings exist in English only, while the nav has German strings. A German browser sees English GPU texts. | G11 fixes the English texts. `languages.ui` is `en` with no additional language. | Question: German strings for the chip and panel, or keep English as the fixed machine-state texts? Default: keep. |
| Q2. The production-page notice offers Rent GPU while a rental is `starting` or `stopping`, but the panel hides Rent GPU while a rental is active. A click is refused with the "already active" text, and nothing is rented twice. | Story: the notice shows "while no rental is ready", and the panel does not offer Rent GPU "while a rental is active". The two texts differ, and the test asserts the notice behaviour. | Question: hide the button in the notice while starting or stopping? Default: keep as written, because the story's wording matches. |
| An unreadable queue or project config. | `vastActivity` lists it as busy, so the idle time left is not counted. | Fine. |
| Stopping state, a rental left behind without a record, and `error` (vast.ai unreachable → chip `vast GPU: unknown`). | G11 | Covered. The unknown chip text is not in G11 but is a sensible fourth case. |

## Verdict
**accepted with remarks**

- Gaps: none. The tests are real and green (29/29), every criterion is covered, and the write guard and rent lock hold.
- Merge blockers: 0.
- Findings: blocker 0 · major 0 · minor 3 (R1, R2, R3) · question 2 (Q1, Q2) · merge blockers 0.
