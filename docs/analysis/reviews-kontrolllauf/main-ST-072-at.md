# Acceptance – ST-072: Shut down the rented GPU and record its cost
Date: 2026-12-15 · Tests run: `npx vitest run tests/gpu-down.test.ts tests/gpu-up.test.ts` → 46 passed, 0 failed (8 in gpu-down, 38 in gpu-up, which the story touched); `tsc --noEmit` clean · Preview: none

## Scenarios
Traceability: `check-scenarios.ts ST-072` → 3/3 scenarios covered, titles exact.

| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Shutting down destroys the rental and records its cost | `tests/gpu-down.test.ts` | Given: a real `gpuUp` against the fake vast.ai at 1.20/h, clock advanced to exactly 90 min after rent. When: `gpuDown`, the same function the CLI `gpu down` calls. Then: `destroyed == ['4242']`, reason `user` (result and record), cost asserted against the literal 1.8, running_seconds 5400. | pass |
| A rental left behind by a crash is shut down | `tests/gpu-down.test.ts` | Given: vast.ai lists instance 77 labelled `coreslopper:demo-workspace`, and the workspace has no rental file. When: `gpuDown`. Then: `destroyed == ['77']`, reason `user`; a record is written from vast's price and start (cost 1.2 after 1 h). | pass |
| Without an active rental nothing is shut down | `tests/gpu-down.test.ts` | Given: only an instance with another workspace's label (shows the label filter). Then: the logged lines equal `['no vast GPU is active']` exactly, no DELETE request, no record written. | pass |

The tests call `gpuDown()`, not the commander action. The wiring in `index.ts` is a thin `run(...)` call, the same as `gpu up`, so I accept it.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at design size / lists fast | no (`ui: false`, CLI only) | – | n/a |
| Journal entry per command | no | conventions.md: "There is no event journal"; the cost record in `.cache/gpu-rentals.json` is the story's own record | n/a |
| Texts from message catalogs | CLI texts | Texts are constants in core (`GPU_NONE_ACTIVE`, `shutdownFailedText`). The project has no CLI catalog for `gpu up` either. | ok |
| No personal data / secrets in logs and records | yes | Test asserts the access token is not in `gpu-rentals.json`. Log lines hold only the instance id, the reason, time and cost. | ok |
| Record file hygiene | yes | `.cache/` is git-ignored. Written atomically under a file lock (`withFileLock`, `writeJsonAtomic`). Schema-validated on read. | ok |
| Destroy, never stop (invariant) | yes | `destroyInstance` is a DELETE. The test asserts `destroyed`. | ok |
| Failure never hides a billing rental | yes | Failed destroy: records nothing and throws "It may still be billing – check vast.ai." (test). Failed record write after a destroy is reported and the shutdown still counts. | ok |
| Security advisories | n/a | no dependency change | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| `gpu down` reads the whole `VAST_*` config (`readVastConfig`), so an invalid `VAST_DISK_GB` or `VAST_MAX_HOURS` stops the shutdown with a config error while the rental keeps billing. Down needs only the API key. | The rule "an invalid value is a configuration error before vast.ai is asked" is in CMD-RentGpu; nothing says it applies to shutdown. | question – recommended answer: down checks only `VAST_API_KEY`, because refusing to shut down costs money. Small change in `gpuDown`. |
| A destroyed instance that vast.ai still lists for a moment (state `exiting`) and already has a closed record: a second `gpu down` appends a second record for the same instance. | none | question – recommended: `no fix` for now. vast's DELETE is immediate in the research (F6) and the second-down test passes. |
| Several instances with the label: all are destroyed, one record each. | Invariant says "at most one active", and destroying every labelled instance is the conservative choice. | no fix – conservative |
| `gpu down --json` with nothing active prints `{"shutDown":[]}`, and the text "no vast GPU is active" only without `--json`. | none | no fix – consistent with `gpu up --json` |
| Rental found only by label with no price or start: shut down, record without cost, output says "cost unknown – see vast.ai" (test present). | none | no fix – covered by an extra test |
| Malformed or `null` bodies from vast.ai (`instances` missing or not an array) → treated as "no instance". A 4xx/5xx → typed error text, no crash. | – | no fix |

No merge blockers: the label filter is exact, the token never reaches the record or the logs, the instance id goes through `encodeURIComponent`, and no input a client sends can reach a 5xx path (this is a local CLI).

## Verdict
**accepted with remarks** – all three scenarios have real tests that assert their Then lines with literal values, and the tests pass. The one remark is the config-strictness question above, recommended to fix with a tiny change.

Findings: blocker 0 · major 0 · minor 0 · question 2 · merge blockers 0
