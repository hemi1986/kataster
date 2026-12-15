# Acceptance – ST-072: Shut down the rented GPU and record its cost
Date: 2026-12-15 · Tests run: `npx vitest run tests/gpu-down.test.ts tests/gpu-up.test.ts` → 46 passed, 0 failed (8 in gpu-down, 3 of them the story's) · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Shutting down destroys the rental and records its cost | `ST-072: Shutting down destroys the rental and records its cost` (tests/gpu-down.test.ts) | Given: real `gpu up` against the fake vast.ai at 1.20/h, clock advanced to exactly 90 min. When: `gpuDown` (the command function behind `gpu down`). Then: destroyed `['4242']`, reason `user` in result and record, cost 1.8 (literal, `toBeCloseTo`), running 5400 s. | OK |
| A rental left behind by a crash is shut down | `ST-072: A rental left behind by a crash is shut down` | Given: instance labelled `coreslopper:demo-workspace` on the fake, fresh workspace without a record. Then: destroyed `['77']`, reason `user`, record written. | OK |
| Without an active rental nothing is shut down | `ST-072: Without an active rental nothing is shut down` | Given: only an instance of another workspace. Then: exact output line `no vast GPU is active`, no DELETE request, no record. | OK |

Traceability: `check-scenarios.ts ST-072` → 3/3 covered.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Destroys, never stops (AGG-GpuRental invariant) | yes | `gpuDown` only calls `destroyInstance`; the tests check the DELETE | OK |
| Found by label, exact match | yes | `instancesLabelled` filters on `instance.label === label` – another workspace's rental is untouched (scenario 3) | OK |
| Cost recorded in the workspace, not in a project budget | yes | `.cache/gpu-rentals.json`, no `state.json` write | OK |
| Access token not persisted | yes | test "records the rental … without its access token" | OK |
| Every command writes its journal entry | n/a | conventions: "There is no event journal"; the record file is the event | OK |
| Texts from the message catalogs | n/a | conventions: no catalog, English inline strings | OK |
| Personal data in logs | yes | logs hold instance id, reason, time and cost only | OK |
| Failed destroy is not swallowed | yes | error "It may still be billing – check vast.ai." and no record (test) | OK |
| Design size / list performance | n/a | CLI, no UI | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| An invalid optional setting (e.g. `VAST_MAX_PRICE_PER_HOUR=abc`, `VAST_HOURS=0`) makes `gpu down` fail with a configuration error before vast.ai is asked, because `gpuDown` calls `readVastConfig`, which validates all rental settings. The rental keeps billing until the user fixes `.env`. Shutdown only needs `VAST_API_KEY`. The "invalid value is a configuration error before vast.ai is asked" rule is written for CMD-RentGpu; the story's goal is "pay only while I produce". | Not for CMD-ShutDownGpu | fix now: read only the API key in `gpuDown` (a missing key stays a configuration error). |
| `gpu down` while `gpu up` is still booting: `gpu down` closes the record, then `gpu up` sees the dead instance and calls `recordGpuShutDown`, which finds no open record and appends a second record for the same instance id (reason `boot timeout`, cost counted again up to that point). | No | question: should a closed record for the same instance id be reused rather than duplicated? Default: leave it (rare, and the ledger overstates cost only in that race). |
| Several instances carry the workspace's label (invariant says at most one) | AGG-GpuRental invariant 1 | OK – all are destroyed; no change |
| `gpu down` in a workspace whose folder name differs from the one used at rent time (renamed folder) does not find the old rental | Label rule | question: out of scope; the label is the contract |
| Corrupt `.cache/gpu-rentals.json` | – | OK – the instance is destroyed first, the record failure is reported ("Its cost could not be recorded") |
| `--json` with nothing active prints `{"shutDown":[]}` and not the sentence | – | remark: acceptable, the sentence is for humans |

## Verdict
**not accepted** – all three scenarios have real, passing tests, but one gap is to be fixed in this story: an invalid optional setting blocks `gpu down` while the rental keeps billing. `gpuDown` should read only the API key.

Findings: blocker 0 · major 1 · minor 1 · question 2 · merge blockers 0
