# Acceptance – ST-077: The vast GPU chip and panel in the board
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-gpu.test.ts tests/gpu-status.test.ts` → 29 passed, 0 failed (14 + 15) · Preview: none

The story is a task: `check-scenarios` reports 0/0 scenarios, so the six acceptance criteria are the checklist. Each one is matched to evidence below. I also probed the board handler and `productionDetail` with throw-away tests, which I deleted afterwards; the worktree is unchanged.

## Scenarios (acceptance criteria)
| Criterion | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| The chip shows the four states with the G11 texts, read from a mocked vast.ai | `tests/gpu-status.test.ts` "gpu status – the four states" (off, starting, ready, stopping, rental left behind); `tests/board-gpu.test.ts` "shows each of the four states" | Yes. `gpuStatus` reads a fake vast.ai by label. The literals `vast GPU: off`, `starting…`, `ready · $1.23/h · 0:42 · $0.86` and `stopping…` come from the story. The clock is fixed. The chip button's text and state class are asserted. | OK |
| Rent GPU streams rented → booting → ready, and a refusal shows its G11 text | `tests/gpu-status.test.ts` "Rent GPU streams…" and "…a refusal"; `tests/board-gpu.test.ts` "Rent GPU" (2 tests) | Yes. `POST /api/gpu/up` goes through `boardHandler` and returns ndjson. The step order and the literal refusal text are asserted. The page test splits the stream mid-line. It also asserts that the chip stays `off` after the stream. | OK |
| Shut down with two pending vast items asks "2 vast items are waiting. Shut down anyway?" before it calls gpu down | `tests/board-gpu.test.ts` "Shut down" (2 tests); `tests/gpu-status.test.ts` "counts the vast items generating or pending" | Yes. With `waiting: 2` the confirm text is the exact literal. When the user declines, no request is sent. When the user accepts, `/api/gpu/down` is called. The queue count of 2 comes from a real `queue.json`. | OK |
| The production page of a `vast` project shows the notice with Rent GPU while no rental is ready, and not once one is | `tests/board-gpu.test.ts` "the notice on the production page" (3 tests) | **Partly.** `gpuNotice` is tested for off, starting, stopping and ready. The `vast: true` flag is hand-written in the test. Nothing tests that `productionDetail` sets `vast` from `providers.video: vast`. The page placement is only a source regex (`gpuNotice(p, gpuStatus())`). I checked by hand that the flag is set (true in detail and overview), but no test covers it. | Gap (major) |
| `gpu status` prints the same state, price, running time, cost so far and idle time left | `tests/gpu-status.test.ts` "gpu status – the CLI output" (2 tests) | Yes. `formatGpuStatus` is asserted as the exact 6-line literal. A second test spawns the real CLI with `gpu status --json` against a fake fetch. | OK |
| No polling: nothing changes without Refresh (G9) | `tests/board-gpu.test.ts` "no polling (G9)" | Source-level checks: no `setInterval`, `setTimeout` or `EventSource` in `gpu.js`, and `loadGpu` is called once in `app.js`. These are static checks, but they are adequate for a "no timer" claim. The test also covers `loadGpu` keeping its status until the next load. | OK |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size, G3/G11 (chip in the top bar, no navigation entry) | yes | `nav.js` puts the chip after Refresh. The panel is absolutely positioned, with `aria-expanded` and `aria-controls`. I did not render it in a browser (no preview). | OK (not seen live) |
| Lists fast with realistic data | n/a | There is no list. `GET /api/gpu` makes one vast.ai call and reads the queues. | – |
| Every command writes its journal entry | yes | Rent and shut down reuse `gpuUp` and `gpuDown`, which record rentals and events (ST-071 and ST-072). `gpu status` and `GET /api/gpu` are reads. | OK |
| Texts from the message catalogs | yes | `gpu.js` uses `addStrings({ en })` only. The chip texts are fixed G11 literals. `project.json` has no additional UI language, and `t()` falls back to `en`. | OK – remark: no `de` strings, while `nav.js` has them |
| No personal data in logs | yes | The board log lines are the same as the CLI's. There is no key in the output. | OK |
| Writes only from the board's own origin | yes | `trustedWrite` runs before the GPU routes. The test "a write from another page is refused" returns 403 and creates nothing. | OK |
| Docs | yes | `docs/board.md` has a new "The vast GPU" section. | OK |
| Security advisories within 48 h | n/a | No dependencies added. | – |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| `POST /api/gpu/down` with no `VAST_API_KEY` answers **500** (`{"error":"VAST_API_KEY is missing in .env."}`). `ConfigError` is not a `ValidationError`, so the shell maps it to 5xx. A client can send this, though the UI offers no button without a key. `POST /api/gpu/up` without a key answers 200 with an error line, so the two routes are inconsistent. merge-blocker: server-error | Yes, merge-blocker rule: a 5xx on input a client can send. | **Fix now**: in `board-gpu.ts` map a missing key (and any `ConfigError`) to the existing 400/`invalid` path, as `/up` already does with its error line. |
| The chip tests only feed a hand-written `vast: true` to the notice. A `providers.video` change in `board-production.ts` would break the notice unnoticed. | Story criterion 4 ("production page of a `vast` project") | **Fix now**: add a test that `productionDetail` and `productionOverview` return `vast: true` for a project whose video provider is `vast`, and nothing for another provider. |
| Notice for a vast project while vast.ai cannot be asked (`status.error`) or the key is missing: it says "No vast GPU is ready" with a Rent GPU button. The click then ends in an error line (missing key, or vast.ai down). The panel handles both cases without an action. | Story: "Without a key … the panel says VAST_API_KEY is missing"; it does not say what the notice does. | Question – recommended: show the notice's text but no Rent button, and show the missing key text instead, as the panel does. This needs a short change and a test. |
| The Shut down confirmation uses the `waiting` count read at the last Refresh. Items that started or finished since then are not counted. | G9: nothing changes without Refresh. | No fix – deliberate G9 behaviour. |
| Two tabs click Rent GPU at once | `gpuUp` holds the rent lock and refuses when a rental is already listed. | No fix – covered by ST-071. |
| With a failing vast.ai (the fetch throws), my probe of the handler ran for more than 30 s until the test timed out. I did not isolate whether this was `GET /api/gpu` or `POST /api/gpu/down`. The vast client probably retries with real sleeps. A slow chip load would block the first page load and every Refresh. | Not covered by a rule. | Question – recommended: bound the status request (a short timeout) so the chip falls back to `vast GPU: unknown`, which `loadGpu` already handles. Check the failing-vast.ai case. |
| A rental that `gpu up` is still booting for more than 20 minutes is shown as `starting…` with no actions. | Story: Rent GPU is not offered while a rental is active. | No fix – as specified. |
| Invalid `VAST_IDLE_MINUTES` / `VAST_MAX_HOURS` (`config.problems`) are not shown in the panel. | None. | No fix – the watchdog's Activity names them once. |

## Verdict
**not accepted**: one merge-blocker (`server-error` on `POST /api/gpu/down` without a key), and criterion 4 has no test for the `vast` flag that drives the notice. The other five criteria are met and their tests pass.

Findings: blocker 1 (merge-blocker: server-error) · major 1 (untested `vast` flag) · minor 2 (no `de` strings; notice offers Rent GPU without a key or with vast.ai unreachable → covered as question) · question 2 (notice without key/with error; failing vast.ai timing). Merge blockers: 1.
