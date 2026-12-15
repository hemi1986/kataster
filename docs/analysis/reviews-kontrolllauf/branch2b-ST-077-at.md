# Acceptance – ST-077: The vast GPU chip and panel in the board
Date: 2026-12-15 · Tests run: `npx vitest run tests/board-gpu.test.ts tests/gpu-status.test.ts tests/gpu-up.test.ts tests/gpu-down.test.ts tests/gpu-watch.test.ts` → 5 files, 108 passed, 0 failed · Preview: none

The story is a task: it has no Gherkin scenarios (`check-scenarios`: 0/0), so the acceptance criteria and the task bullets are the checklist.

## Scenarios (acceptance criteria)
| Criterion | Test (file) | Really checked? | Result |
|---|---|---|---|
| Chip shows the four states with the G11 texts, read from a mocked vast.ai | `gpu status – the four states` (tests/gpu-status.test.ts: off, starting, ready with `vast GPU: ready · $1.23/h · 0:42 · $0.86`, stopping, a rental left behind) via `gpuStatus` against `fakeVast`; `shows each of the four states with its G11 text` (tests/board-gpu.test.ts) for the chip element and its state class; `GET /api/gpu` for the route | Yes. The state comes from the mocked vast.ai by the label, with literal expected texts. The stopping case uses a closed record. | pass |
| Rent GPU streams rented → booting → ready; a refusal shows its G11 text | gpu-status.test.ts `Rent GPU streams …` and `… a refusal` go through `POST /api/gpu/up` of `boardHandler` and check the NDJSON steps, the literal rented line and the G11 refusal. board-gpu.test.ts clicks the button on a fake DOM, with the stream split mid-line, and checks the log lines and that the chip text is unchanged (Refresh only). | Yes. Real entry point on both sides. The page and the server are tested separately, with no browser test. | pass |
| Shut down with two pending items asks "2 vast items are waiting. Shut down anyway?" before it calls gpu down | board-gpu.test.ts `with two pending vast items asks before it calls gpu down` (declined → no request; accepted → `POST /api/gpu/down`); `counts the vast items generating or pending` gives waiting=2 from the queue; `Shut down destroys the rental` | Yes. The literal text, the order (no request before confirmation) and the "no question when nothing waits" case are all checked. | pass |
| The production page of a vast project shows the notice with Rent GPU while no rental is ready, not once one is | board-gpu.test.ts `a vast project shows "No vast GPU is ready" …` (off, starting and stopping show it, ready and a non-vast project do not); `its Rent GPU streams into the notice`; a source check that production.js places `gpuNotice(p, gpuStatus())` | Mostly. `ProductionProject.vast` has no test of its own; the page test passes `vast: true` by hand and the page placement is only a regex on the source. | pass (remark 1) |
| `gpu status` prints the same state, price, running time, cost so far and idle time left | `gpu status prints the same …` (literal 6-line output), `--json runs as a command` (spawns the real CLI with a fake fetch) | Yes. | pass |
| No polling (G9) | `no polling (G9)` checks gpu.js for timers, SSE and sockets, and that app.js calls `loadGpu` once, only from `loadNav(true)` (first load and the two Refresh paths) | Acceptable. A negative property tested on source text. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Authorization of the new commands | yes | `POST /api/gpu/up` and `/down` sit behind `trustedWrite` (release-board.ts:462, before the gpu route); test `a write from another page is refused` → 403, nothing rented. | OK |
| Error handling on client input | yes | The routes read no body and no parameters. Other methods and unknown `/api/gpu/*` paths fall through to the normal 404. `gpuDown` failures go to the handler's catch. | OK |
| Journal entry per command | yes | Rent and shut down use the existing `gpuUp` / `gpuDown`, which write `gpu/rentals.json` (ST-071/072). The board adds no new write path. | OK |
| Texts from message catalogs | yes | gpu.js uses `addStrings`/`t`. The G11 chip and refusal texts are literal and English-only as G11 specifies. UI languages: `en` only. | OK |
| No personal data / secrets in logs | yes | The board logs `board: <gpu line>`: GPU, price, rental id and label. The API key is only in the request header. The streamed ready line includes the tunnel host but not the token. | OK |
| Docs | yes | docs/board.md "The vast GPU" and workspace/AGENTS.md (`gpu status`) updated. | OK |
| Design size, no polling, G3 (not a navigation entry), G9, G11 | yes | The chip sits in `.nav-apart` next to Refresh. The panel is an absolutely positioned popover. Not seen in a browser (no preview), only through fake-DOM tests. | OK (remark 2) |
| Performance with realistic data | n/a | One status request on load/Refresh. `vastActivity` reads the queues of all projects, as the watchdog already does. | OK |
| Advisories | n/a | No dependency added. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| The notice offers Rent GPU while a rental is `starting` or `stopping` (the panel offers none then). A click is refused by `gpuUp` (`GPU_ALREADY_ACTIVE`), so nothing is rented twice. | Story Task: "Rent GPU is not offered while a rental is active" (panel) vs "own Rent GPU button while no rental is ready" (notice). The test encodes the literal notice wording. | remark: the button leads to a refusal text. Consider showing the notice without a button, or "starting…", while a rental is active. No fix needed to accept. |
| Two Rent clicks, from the panel and the notice, or two tabs | `GPU_RENT_IN_PROGRESS` and `GPU_ALREADY_ACTIVE` in gpu.ts refuse the second one. | none |
| vast.ai unreachable on load | The chip says `vast GPU: unknown`, the panel shows the error and no action. G11 does not list this text. | remark, matches the intent |
| The panel closes on Refresh (the nav is redrawn) and a Rent log is lost on a route change | G9 | none |
| Idle time for a rental with no ready record (left behind) | Counted from the start time, as the watchdog does. | none |
| Series/episode pages | Notice is placed in `renderProject`, which episode projects use; a series page has no video provider. | none |

## Remarks (not fixed)
1. `ProductionProject.vast` (board-production.ts) is not covered by a test of its own.
2. No browser run was possible (no preview): layout of the chip and popover at the design size is unverified.
3. `npm run typecheck` passes (exit 0). It is not a remark on the code, only a note that it was run.

## Merge blockers
None.

## Verdict
**accepted with remarks**

Findings: blocker 0, major 0, minor 3 (the notice's Rent button while a rental is active; the untested `vast` flag; no browser check), question 0. Merge blockers: 0.
