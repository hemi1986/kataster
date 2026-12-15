# Acceptance – ST-071: Rent a GPU on vast.ai for MiniMax H3
Date: 2026-12-15 · Tests run: `npx vitest run tests/gpu-up.test.ts` → 12 passed, 0 failed (4 scenario tests + 8 configuration/vast.ai answer tests); `npx tsc --noEmit` clean · Preview: none

Traceability: `check-scenarios.ts ST-071` → 4/4 scenarios covered.

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A GPU under the price cap is rented and becomes ready | `tests/gpu-up.test.ts` | Given: fake vast.ai with one 1.20 offer and no instances, workspace folder `demo-workspace`, fixed clock. When: `gpuUp` (the function behind `gpu up`). Then: label `coreslopper:demo-workspace` in the create body and in the result, price 1.2 (literals); a 43-char token goes in as `WEB_PASSWORD`, the probe with `Bearer <token>` is seen and the last probe has no authorization; the token differs between two rentals; nothing is destroyed. | pass |
| No offer under the price cap rents nothing | `tests/gpu-up.test.ts` | Cap 1.50, offers 1.89 and 2.40. The error contains the literal "No RTX PRO 6000 S under $1.50/h. Cheapest now: $1.89/h."; `created` is empty. | pass |
| An active rental is not rented twice | `tests/gpu-up.test.ts` | Given: vast.ai lists an instance with the label (the test passes it through the label query, not a local record). Then: error "a vast GPU is already active", `created` empty. | pass |
| A rental not ready within 20 minutes is shut down | `tests/gpu-up.test.ts` | Fake clock, ComfyUI never answers. The instance is destroyed (`destroyed == ['4242']`), the error is the literal text, and the last log line contains "boot timeout". The cost, $0.40 = 1.20 × 20 min, is a literal. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at the design size / lists fast | no (`ui: false`, CLI only) | – | n/a |
| Every command writes its journal entry | no journal exists (conventions: "There is no event journal"); the rental is not stored yet (the data model leaves its storage to a later story) | conventions "Commands and events" | OK |
| Texts from the message catalogs | no catalog exists (conventions "UI and texts": CLI messages are inline) | texts match G11 word for word, including the extra "Raise VAST_MAX_PRICE_PER_HOUR or try later." | OK |
| Configuration errors before vast.ai is asked | yes | tests for a missing key, `abc`, `0` and `-1` assert `requests == []` | OK |
| No personal data / secrets in logs | yes | the logs and error messages carry the instance id, label, price and URL. They never carry the API key or the token. The API key is sent only to console.vast.ai. | OK |
| 429 is waited out (F7) | yes | test "waits out a 429": three 429s, the fourth try succeeds | OK |
| Destroy, never stop (F6) | yes | `DELETE /instances/{id}/`; the same path runs when following the boot fails | OK |
| Mocked vast.ai, no key in CI | yes | `fakeVast` in the test file | OK |
| `.env.example` documents the settings | yes | the 7 `VAST_*` entries | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| The offer search sends `gpu_name: {in: ["RTX PRO 6000 S"]}` with spaces, but the research (F2) shows the REST form with underscores (`RTX_4090`). The mock cannot tell. Only the matching of the answer is normalised (`sameGpu`). | Not decided. If vast.ai matches exactly, `gpu up` would always say "None is offered now". | question – recommend sending the underscore form (`RTX_PRO_6000_S`) as well as the spaced one in the `in` list. Check once against the real API before the first live rental. |
| Two `gpu up` runs at the same moment both see no labelled instance and both rent. | AGG-GpuRental invariant "at most one active rental per workspace". It is checked by asking vast.ai, but nothing serialises the check and the create. | question – recommend a `withFileLock` around the check and create, in the workspace's `.cache`. Not tagged: it is a race between two runs, not a case/whitespace bypass. Decide with ST-077 (the board button calls the same command). |
| The portal call `get-all-quick-tunnels` goes to `http://<ip>:<mapped port>` with the token as bearer, in cleartext. The story says "over the HTTPS URL … no direct port". | HS-270 names exactly this call, with the tunnel as the fallback. The token lives only as long as the rental. | question – recommend no fix, since it follows the decision HS-270. The portal's own HTTPS option (`ENABLE_HTTPS`) could be asked for later. |
| Ctrl-C or a crash between rent and ready leaves a running instance. | Covered by the invariant: the label finds it, and a second `gpu up` is refused with "already active". `gpu down` is ST-072. | no fix – the label is the safety net by design. |
| "Boot timeout" reaches the user only as a log line and the error text. There is no shutdown record yet (EVT-GpuShutDown with reason, running time, cost). | The story asserts only the destroy, the reason in the text and the error. | no fix – storage of rentals is left to a later story (data model). |
| The refusal for "no offer of that GPU at all" ("None is offered now. Try later.") has no test. | Not worded in G11. | no fix – harmless, the same code path as the capped case. |

## Merge blockers
None. I tried the input a client can send: a missing key, `abc`, `0` and `-1`, spaces and comma lists in `VAST_GPU`, vast.ai answering 429 and 4xx, and an unprotected ComfyUI. None crashes, none leaks a secret, and none gets round the one-rental rule. A rental the boot check cannot follow is destroyed, not left behind.

## Verdict
**accepted with remarks** – the 4 scenarios have real tests and pass, and the texts match G11. The remarks are the three questions above. Only the GPU-name format is worth settling before the first live rental.

Findings: blocker 0 · major 0 · minor 2 (boot-timeout reason only in a log line; no-offer-at-all text untested) · question 3 (GPU name format, concurrent `gpu up`, cleartext portal call) · merge blockers 0
