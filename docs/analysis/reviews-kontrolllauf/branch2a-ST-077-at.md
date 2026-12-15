# Acceptance – ST-077: The vast GPU chip and panel in the board
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-gpu.test.ts tests/gpu-status.test.ts` → 29 passed, 0 failed · Preview: none

ST-077 is a task with six acceptance criteria and no Gherkin scenarios (`check-scenarios`: 0/0, traceability OK). Each criterion is mapped to its evidence below.

## Scenarios (acceptance criteria)
| Criterion | Test (file) | Really checked? | Result |
|---|---|---|---|
| Chip shows the four states with the G11 texts, read from a mocked vast.ai | `gpu status – the four states` (off, starting, ready `vast GPU: ready · $1.23/h · 0:42 · $0.86`, stopping, a rental left behind) in `tests/gpu-status.test.ts`; `shows each of the four states with its G11 text` in `tests/board-gpu.test.ts` | Yes. The mock is `fake-vast` with a fixed clock. Literal texts are asserted. The ready test rents through `gpuUp` and advances the clock to 42 min. The chip is rendered from the status through the real `gpuChip`. `GET /api/gpu` is tested through `boardHandler`. | pass |
| Rent GPU streams rented → booting → ready; a refusal shows its G11 text | `Rent GPU streams…` and `…a refusal…` in `tests/gpu-status.test.ts` (through `boardHandler`, NDJSON); `Rent GPU` and `notice` in `tests/board-gpu.test.ts` (the click renders the lines, the chip stays until Refresh) | Yes. Step order, literal texts and the refusal line are asserted. The refusal test confirms no instance was created. The test also covers a stream split mid-line. | pass |
| Shut down with two pending vast items asks "2 vast items are waiting. Shut down anyway?" before it calls gpu down | `Shut down › with two pending vast items…` in `tests/board-gpu.test.ts`; `counts the vast items generating or pending` and `Shut down destroys the rental` in `tests/gpu-status.test.ts` | Yes. Declining makes no request. Confirming sends `POST /api/gpu/down`. The count is derived from a real queue file (pending + generating = 2, passed is not counted). | pass |
| Production page of a `vast` project shows the notice with Rent GPU while no rental is ready, and not once one is | `the notice on the production page` (3 tests) in `tests/board-gpu.test.ts` | Yes for the notice builder (shown for off, starting and stopping; null for ready and for a non-vast project). The page wiring is only a source-regex check (`gpuNotice(p, gpuStatus())`). The `vast` flag from `board-production.ts` has no direct test. This is acceptable; see remark 2. | pass |
| `gpu status` prints the same state, price, running time, cost so far and idle time left | `gpu status prints the same…` (literal output), and `gpu status --json runs as a command` (spawns the real CLI against a fake fetch) in `tests/gpu-status.test.ts` | Yes. Literal output, with idle time left of 20 min. | pass |
| No polling: apart from the streamed Rent GPU answer, nothing changes without Refresh (G9) | `no polling (G9)` in `tests/board-gpu.test.ts` | Mostly structural. It checks the source for timers and sockets and for the number of `loadGpu` and `loadNav(true)` call sites. `loadGpu keeps the status until the next load` checks the behaviour. No browser test exists, but the criterion is structural by nature. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size | yes (UI) | The chip is placed in the top bar. The panel is an absolutely positioned popover with `min-width: 260px`, right-aligned. No browser or preview run was possible. | OK, not visually verified |
| Lists fast with realistic data | partly | `GET /api/gpu` makes one vast.ai call plus one queue scan, once per load and Refresh. `vastActivity` was already used by the watchdog. | OK |
| Every command writes its journal entry | yes | Rent GPU and Shut down reuse `gpuUp` and `gpuDown`, which write the rental records (`recordGpuRented`, `recordGpuReady`, `recordGpuShutDown`). The board adds no new command with its own state. | OK |
| Texts from the message catalogs | yes | `board/gpu.js` uses `addStrings({ en })`. The chip and status texts are G11 literals, built on the server. The project's UI language is `en` only. | OK |
| No personal data in logs / responses | yes | The board logs `board: <step text>`: GPU, price, rental id, workspace label. The API key is never put in a response. The Bearer header is built in the client, and errors go through `asErrorMessage`. | OK |
| Writes guarded | yes | `/api/gpu/up` and `/api/gpu/down` are POST routes behind `trustedWrite`. Tested: a foreign origin gets 403 and creates nothing. | OK |
| Security advisories | n/a | No dependency changes. | – |
| Docs | yes | `docs/board.md` has a "The vast GPU" section. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| Notice on the production page offers Rent GPU while the rental is `starting` or `stopping`. The test asserts this. Clicking can only end in the refusal "already active" (`GPU_ALREADY_ACTIVE` guard in `gpuUp`), so there is no double rent. | Task: "Rent GPU is not offered while a rental is active" (Panel bullet). The Notice bullet says "while no rental is ready". The two read differently. | Question (remark): leave as written, or hide the button while a rental is active. Default: leave as it is; the refusal is safe and no money is at risk. |
| More than one instance under the workspace label: only `instances[0]` is shown. | `gpu down` handles every listed rental. The story is silent. | Question: the chip may show one of several billing rentals. The rent guard makes this rare; leave as is. |
| A record exists without `ready_at` and the instance is `running` (a crash between ready and recording): shown as `starting…` for good. | Story is silent. | Question: rare; leave as is. |
| vast.ai unreachable: the chip says `vast GPU: unknown`, with the panel showing the error text and no action. | The story names no text for it. | Remark: sensible; no change. |
| Booting rental (`starting`): no Shut down in the board; only `gpu down` on the CLI. | Task: "one action: Rent GPU (off) or Shut down (ready)". | Remark: as specified. |
| Waiting count and idle time are as of the last Refresh. Shut down asks with that count. | G9: no polling. | Remark: as specified. |
| Two tabs click Rent GPU at once. | `takeRentLock` and `GPU_RENT_IN_PROGRESS` exist. | Fine. |
| Other roles / the other language | Single-user board; UI language is `en` only. | None. |

Merge-blocker probe: the new routes take no body or parameters (`POST` bodies are ignored), so malformed JSON and wrong types cannot reach logic. Foreign-origin writes are refused. The API key is not exposed. Instance fields from vast.ai are rendered through `el(..., { text })`, not HTML. No blocker.

## Verdict
**accepted with remarks**

Remarks (not gaps):
1. The notice's Rent GPU in `starting` or `stopping` (see the first edge-case row). It is safe because of the refusal.
2. The page-level wiring (`production.js`, `app.js`) and the `vast` flag in `board-production.ts` are covered by source-text checks and a unit test of the builder only. There is no browser test.

Findings: blocker 0, major 0, minor 2, question 3. Merge blockers: 0.
