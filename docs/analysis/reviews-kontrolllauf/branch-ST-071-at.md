# Acceptance – ST-071: Rent a GPU on vast.ai for MiniMax H3
Date: 2026-12-15 · Tests run: `npx vitest run tests/gpu-up.test.ts` → 12 passed, 0 failed (4 scenario tests + 8 configuration/vast.ai-answer tests) · `check-scenarios.ts ST-071` → 4/4 covered · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A GPU under the price cap is rented and becomes ready | `tests/gpu-up.test.ts` – "ST-071: A GPU under the price cap is rented and becomes ready" | Given: fake vast.ai with one 1.20 offer, no instance, workspace folder `demo-workspace`. When: `gpuUp` (the function behind `gpu up`). Then: label `coreslopper:demo-workspace` and price 1.2 asserted as literals; template hash asserted; token is passed as `WEB_PASSWORD` (random, differs between two rentals); ComfyUI probed with the token and the last probe without it (the fake refuses it; ready is only returned if the refusal came) | OK |
| No offer under the price cap rents nothing | same file – "ST-071: No offer under the price cap rents nothing" | Offers 1.89 and 2.40, cap 1.50; the literal message is asserted (as a substring of the longer G11 text with "Raise VAST_MAX_PRICE_PER_HOUR or try later."); `created` is empty | OK |
| An active rental is not rented twice | same file – "ST-071: An active rental is not rented twice" | Fake holds a running instance labelled `coreslopper:demo-workspace`; the literal refusal is asserted; no instance created | OK |
| A rental not ready within 20 minutes is shut down | same file – "ST-071: A rental not ready within 20 minutes is shut down" | Fake clock (no real waiting), ComfyUI never answers; `DELETE` of instance 4242 asserted (destroyed, not stopped); failure text asserted with cost $0.40 (1.20 × 20 min); last log line contains "boot timeout". The reason is only a log line – the repo has no event journal (conventions), so nothing more to assert | OK |

Extra tests cover: missing key and invalid `VAST_DISK_GB` before vast.ai is asked, 429 waited out, server that answers without the token is not ready, cheapest verified on-demand offer from a comma list, credit message pass-through.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Journal entry per command | No | `docs/engineering/conventions.md`: "There is no event journal"; events are derived | n/a |
| Texts from message catalogs | Partly | Refusal texts match G11 exactly (`gpu-rental.ts`); the project keeps English CLI texts inline elsewhere too | OK |
| No personal data in logs | Yes | Logs hold GPU, price, instance id, label, URL; the access token and API key are never logged or put into an error | OK |
| Configuration error before vast.ai is asked | Yes | tests for missing key and invalid disk (`vast.requests` empty) | OK |
| Mocked vast.ai API, no key in CI | Yes | `fakeVast` in the test | OK |
| 429 without Retry-After is waited out | Yes | test "waits out a 429" (3 × 429, then 200) | OK |
| Design size, list speed, UI | No | `ui: false` | n/a |
| Security advisories | No | no new dependency | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| Wire format of `gpu_name` in the offer search: the client sends `["RTX PRO 6000 S"]` (spaces); research F-search shows `{"in": ["RTX_4090"]}` (underscores). The mock accepts any value, so the real format was never checked. If vast.ai wants underscores, `gpu up` always says "None is offered now" | Not stated; research line 37 shows underscores | question – default: send both spellings (spaces and underscores) in the `in` list; the client-side `sameGpu` already treats them as equal |
| The access token goes once per poll as a bearer over plain `http://<ip>:<port 1111>` to the portal to find the tunnel URL; the story says the token is sent over the HTTPS URL, "no direct port" | HS-270 decides exactly this route (portal with bearer, then HTTPS tunnel); F9 mentions HTTPS for 1111 only with `ENABLE_HTTPS` | question – accept the decision, or ask whether the portal call may be made over HTTPS |
| Ctrl-C or a crash of the CLI while the rental boots leaves the instance running and costing money; only the next `gpu up` would report "already active" | Invariant "found after a crash" covers the double rental, not the cost; idle/max-runtime shutdown belongs to a later story (`VAST_IDLE_MINUTES`, `VAST_MAX_HOURS` are read but unused here) | question – default: leave to the watchdog story; check it covers a rental that never became ready |
| If destroying the instance after a failed boot poll (`shutDown().catch(() => undefined)`) fails, the original error is thrown without saying that the instance may still run | none | question – default: add "check vast.ai for instance N" to the message (small) |
| Two `gpu up` at the same moment (CLI plus board button) both pass the label check before either creates | Invariant "at most one active rental" | question – default: the board (ST-077) serialises the click; no lock here |
| An instance with the label in any state (also exited/stopped) counts as active | consistent with "stopped instance keeps costing" (F6) | no action |
| Other role / language | single user, English texts | none |
| Input robustness: `VAST_MAX_PRICE_PER_HOUR` = `abc`, `0`, `-1`, `1e999` → `ConfigError` before any request; empty `VAST_GPU` → default; spaces/case in GPU names are normalised in the match | covered by `readVastConfig` / `sameGpu` | no gap found, no 5xx/crash path reachable by client input |

## Verdict
**accepted with remarks** – all four scenarios have real tests that pass, no rule is violated, no merge blocker found. Five open questions above (the first, the `gpu_name` wire format, is the one most likely to bite on the first real rental).

Findings: blocker 0, major 0, minor 0, question 5 · merge blockers 0
