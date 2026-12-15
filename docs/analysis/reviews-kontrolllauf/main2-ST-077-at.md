# Acceptance – ST-077: The vast GPU chip and panel in the board
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-gpu.test.ts tests/gpu-status.test.ts` → 29 passed, 0 failed · Preview: none

ST-077 is a task, so it has no Gherkin scenarios (`check-scenarios.ts`: 0/0). The acceptance criteria stand in for them.

## Scenarios (acceptance criteria)
| Criterion | Test (file) | Really checked? | Result |
|---|---|---|---|
| The chip shows each of the four states with the G11 texts, read from a mocked vast.ai | `tests/gpu-status.test.ts` "gpu status – the four states" (off, starting, ready, stopping, rental left behind); `tests/board-gpu.test.ts` "shows each of the four states with its G11 text" | Yes. Texts are literals (`vast GPU: ready · $1.23/h · 0:42 · $0.86`). vast.ai is faked and the real `gpuUp` makes the rental. The page test drives the real `gpuChip` through a fake DOM. | OK |
| Rent GPU streams rented → booting → ready, and a refusal shows its G11 text | `board-gpu.test.ts` "Rent GPU" (stream split mid-line; chip unchanged until Refresh); `gpu-status.test.ts` "Rent GPU streams …" and "… a refusal with its G11 text" | Yes. The route runs the real `gpuUp` and the NDJSON lines are asserted. The refusal literal is checked on the server and on the page. `vast.created` is empty after a refusal. | OK |
| Shut down with two pending vast items asks "2 vast items are waiting. Shut down anyway?" before it calls gpu down | `board-gpu.test.ts` "Shut down › with two pending vast items asks before it calls gpu down"; `gpu-status.test.ts` "counts the vast items generating or pending" | Yes. A declined confirm gives no request; an accepted confirm gives `POST /api/gpu/down`. The count comes from real queue files (pending + generating, not passed). | OK |
| The production page of a `vast` project shows the notice with Rent GPU while no rental is ready, and not once one is | `board-gpu.test.ts` "the notice on the production page" (3 tests) | Partly. The notice function is tested for off, starting, stopping and ready, and for a non-vast project. The wiring into the page is checked by a source regex (`gpuNotice(p, gpuStatus())`). `board-production.ts` setting `vast: true` is not covered by a test that sets `providers.video: vast`. It works by code reading. | OK (remark below) |
| `gpu status` prints the same state, price, running time, cost so far and idle time left | `gpu-status.test.ts` "gpu status – the CLI output" (formatted output with literals, and a real CLI run with `--json`) | Yes. | OK |
| No polling: apart from the streamed Rent GPU answer, nothing on the page changes without Refresh (G9) | `board-gpu.test.ts` "no polling (G9)" | Source checks: no timer, `EventSource` or `WebSocket`; `loadGpu` is called once, from `loadNav(true)`. Weak but sufficient for a structural property. | OK |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Texts from the message catalogs / both languages | Yes | `gpu.js` registers `en` only. The rest of the nav has `de`. `t()` falls back to `en`, so a German browser shows English GPU texts. The G11 chip texts are literal English. | Remark (see questions) |
| Every command writes its journal entry | Rent and Shut down reuse `gpuUp` and `gpuDown`, which record `gpu/rentals.json`. `gpu status` and `GET /api/gpu` are reads. | `gpu-status.test.ts` "Shut down destroys the rental" | OK |
| No personal data in logs | Yes | Board logs `board: <step text>` (rental id, label, GPU, price). No key in logs or responses. The `Bearer` key is only in the request header. | OK |
| Guard on writes | Yes | The origin guard runs for `POST /api/gpu/*` (test "a write from another page is refused" → 403, nothing rented). | OK |
| 5xx on input a client can send | Yes | `POST /api/gpu/down` without `VAST_API_KEY` answers **500** `{"error":"VAST_API_KEY is missing in .env."}` (tried with `boardHandler({gpu:{env:{}}})`). `gpuDown` throws `ConfigError`, which the shell maps to 500, since only `ValidationError` becomes 400. | **merge-blocker: server-error** |
| Design size / G11 layout, contrast | Yes | The chip sits right of Refresh in `nav.js`. CSS uses tokens and a panel `min-width` of 260px. Not viewed in a browser (no preview). | OK, by code reading |
| Fast lists with realistic data | n/a | One status request. `vastActivity` reads the queue files of all projects on every Refresh. That is the same work the watchdog does. | OK |
| Docs | Yes | `docs/board.md` and `workspace/AGENTS.md` updated. | OK |
| Security advisories | n/a | No dependency change. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| `POST /api/gpu/down` with no `VAST_API_KEY` returns 500 | Merge-blocker rule: 5xx on a client-sendable request. | **fix now** – `merge-blocker: server-error`. Conservative fix: in `board-gpu.ts` catch `ConfigError` (or any error from `gpuDown`) and answer 400 `{error}`. Add one test for it. |
| Notice with Rent GPU is shown while the rental is `starting` or `stopping`, and when the key is missing or vast.ai could not be asked. The click is then refused (`GPU_ALREADY_ACTIVE`, or "VAST_API_KEY is missing in .env."). | The story says the notice has a Rent GPU button "while no rental is ready", and the panel's Rent GPU is "not offered while a rental is active". The notice is therefore consistent with the story's wording. | question – recommended: in the notice, hide the button while `starting` or `stopping` and show the same text as the chip. The story's wording allows the current behaviour, so `no fix` is also defensible. |
| A rental that is `starting` cannot be shut down from the board (Shut down only when `ready`). A stuck boot has to be handled with `gpu down` on the CLI or by the watchdog's overdue shutdown. | Story: "Shut down (ready)". | question – recommended: `no fix – matches G11 and the story; the boot limit shuts a stuck rental down`. |
| German UI: GPU panel and notice texts appear in English. | `docs/board.md` and nav have `de` strings. | question – recommended: add `de` strings (Rent GPU → "GPU mieten", Shut down → "Herunterfahren", …) or keep English as a deliberate exception, since G11 fixes the chip texts as literals. |
| Rent GPU clicked from two tabs at once | Guarded by `takeRentLock` and by `GPU_ALREADY_ACTIVE`. | no fix – already handled; the second click shows the refusal. |
| Closing the page while Rent GPU streams | The server keeps renting (`gpuUp` runs to the end); `res.write` after close is harmless. | no fix – the rental is recorded and shown on the next Refresh. |
| Shut down confirm uses `waiting` from the last Refresh, so it can be stale | G9 (no polling). | no fix – a stale count is the price of G9; the text names the count at the last Refresh. |
| vast.ai unreachable: chip `vast GPU: unknown` with the error in the panel, no action. | Not in G11's four texts. | no fix – a fifth, honest state; shown only on failure. |
| No test covers `project.yaml` with `providers.video: vast` producing `vast: true` in `board-production.ts`. | – | no fix – small and covered by reading; add a line to the production-board test if touched again. |

## Verdict
**not accepted** – one merge blocker: `POST /api/gpu/down` without a key answers 500 (`merge-blocker: server-error`). All six criteria are met and the 29 tests pass. Fix: answer 400 for the missing-key error in the Shut down route, add a test, then re-run.

Findings: blocker 1 (merge-blocker server-error, counted as a violated rule), major 0, minor 3 (German texts, notice during starting/stopping, weak page-wiring test for `vast: true`), question 2 (Shut down while starting; German texts). Merge blockers: 1.
