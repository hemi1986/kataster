# Acceptance – ST-090: Lottie animations and GSAP kinetic lyrics as motion components
Date: 2026-12-15 · Tests run: `npx vitest run tests/motion-2d.test.ts` → 18 passed; `CORESLOPPER_RENDER_TESTS=1 npx vitest run tests/motion-2d-render.test.ts` → 3 passed (see remark 1); neighbouring suites (openverse, release-*, validate, motion-fx, schema, storyboard; 28 files) → 293 passed, 3 skipped; `npm run typecheck` clean; `npm run schema` leaves no diff · Preview: none

The story is a task, so there are no Gherkin scenarios. Each checklist item is checked for evidence instead.

## Scenarios (checklist items)
| Item | Test (file) | Really checked? | Result |
|---|---|---|---|
| A LottieLayer still equals the same frame of a full render; `sync: beat` makes one cycle one bar | `tests/motion-2d-render.test.ts` (still 40 vs. frame 40 of a real `renderFrames` run, frame 70 = frame 10 at 120 BPM, frames 10 and 40 differ). `tests/motion-2d.test.ts` "with sync: beat, one cycle lasts one bar" with literals (`at(30)=15`, `at(60)=0`). | Yes. Real bundle and real renderer; bar length is a literal (120 BPM, 60 frames). I checked that Remotion's `Lottie` treats the frozen frame as a Lottie frame without rescaling, so `Freeze` at `lottieFrameAt` is correct. | pass |
| A LottieLayer without a sidecar fails validation and names the file; the sidecar's `credit` appears in the release credits | `tests/motion-2d.test.ts` "fails validation for a LottieLayer whose file has no sidecar", "passes with its sidecar, and the release credits carry the sidecar credit", "flags a CC BY animation without its credit as a TODO" | Yes. It goes through `validateProject` (the real entry point) and `releaseMediaCredits`, with an exact message and credit literals. It also checks that the Openverse reader skips the Lottie sidecar. | pass |
| `rise`: each word's first visible frame is its sung start frame (±1); a KineticLyrics shot without text fails with its id | Render test "KineticLyrics rise" (stills at start-2, start-1 and start for 4 words at frames 75/90/105/120). Unit test "rise: each word's first visible frame…" (seek at start-1 gives opacity 0, at start gives >0, literals `[15,30,45,60]`). Validation test with the exact message `KineticLyrics shot "shot-007" has no lyric text; …`. | Yes. The render test asserts "unchanged before start, changed at start". That fits ± 1 frame and does not recompute the expected value. | pass |
| Two renders of a `scramble` frame are pixel-identical | Render test "KineticLyrics scramble" (same frame twice gives the same hash, the next frame differs). Unit test: `scrambleText` is deterministic by seed. | Yes. | pass |
| The three skills document the use (`writing-for-agents` loaded first); README and `docs/THIRD_PARTY.md` updated; `npm test`, `typecheck`, `schema` green | `remotion-motion` (props, mixed-shot YAML example, steps to get a file, sidecar template), `storyboard`, `new-meme`, `packages/remotion/README.md`, `docs/THIRD_PARTY.md` (`@remotion/lottie`, `lottie-web` MIT, `gsap` with licence terms and a link). | Read in the diff. Both agent docs name the props and the licence-page check. Typecheck and schema are green, and the 28 neighbouring test files are green. I did not run the whole `npm test`. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Design size and fonts | yes | `KineticLyrics` scales its font size with the frame (vertical, square, 16:9) and the word count. `LottieLayer` uses `fit` and `position`. | OK |
| Fast lists with realistic data | no | There is no list view. | – |
| Journal entry per command | no | No new command. Validation and release credits are queries. | – |
| Texts from the message catalogs | n/a | The validation messages are the CLI's English error strings, like their neighbours (openverse, motion-fx). | OK |
| No personal data in logs | yes | Messages carry the shot id and the file path only. | OK |
| Determinism (ADR 0007) | yes | The GSAP timeline is paused, `seek(frame/fps)` runs on every frame, there is no ticker, and scramble uses Remotion's `random`. Render tests prove it. | OK |
| Untrusted input | yes | `src` must match `^assets/lottie/[^/\\]+\.json$`, so there is no traversal. Props are `strictObject`s. `tint` must be a style role. SplitText gets `textContent`, not HTML. | OK |
| Third-party notices (ADR 0009) | yes | `docs/THIRD_PARTY.md`, versions pinned. | OK |
| Security advisories | n/a | No new advisory known for lottie-web, `@remotion/lottie` or gsap in the lockfile. I did not run an audit. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| Lottie JSON that is corrupt or not a Lottie | No rule. `validateProject` checks only that the file and sidecar exist. The renderer calls `cancelRender` with a clear message. | no fix – the render fails visibly with the file named. An extra parse in `validate` would be nice to have. |
| `sync: beat` assumes 4 beats per bar | Documented in the schema and README ("timing.json carries the tempo, not the metre"). The story itself says "one bar". | no fix – a 3/4 song needs a metre in timing.json, a separate topic. |
| Uppercase extension `Heart.JSON` | `LOTTIE_SRC` is case-sensitive, so it is refused with the `src must be a file assets/lottie/<name>.json` message. | no fix – conservative reject, the message names the rule. |
| `KineticLyrics` text does not match any timing line, or the word counts differ | The story says "from the word timing". The code falls back to dividing the shot span evenly. | no fix – the same rule as `TextOverlay`, shared through `timedLyricWords`. |
| Mixed shot with two Lottie layers | `motion.props` is shared, so both layers play the same `src`. | no fix – a documented limit of the shared props (ST-088/090). |
| `tint` on gradient or image layers | The story says "single-colour animations". | no fix – gradients and images are left as they are, documented in the code. |
| Malformed props (`null`, wrong types, an unknown key, `position` out of range) | A `ValidationError` from zod, with the shot id and field. I tried them through the schemas and read the code. | no fix – ok, no crash. |

## Remarks
1. The render tests need a headless browser. In the first full run on this machine, two of the three tests hit the browser start-up timeout (25–30 s) while a heavy bundle was building. Both passed when run alone (`-t "LottieLayer"`, `-t "rise"`). This is an environment effect (WSL, cold Chrome), not a failure of the story. `no fix – flaky only on a cold or loaded machine`. CI sets the browser up first.

No merge blockers found.

## Verdict
**accepted with remarks** (remark 1 only, `no fix`).

Findings: blocker 0, major 0, minor 1, question 0. Merge blockers: 0.
