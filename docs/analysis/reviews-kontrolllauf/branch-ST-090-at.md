# Acceptance – ST-090: Lottie animations and GSAP kinetic lyrics as motion components
Date: 2026-12-15 · Tests run: `npx vitest run tests/motion-2d.test.ts` → 18 passed; `CORESLOPPER_RENDER_TESTS=1 npx vitest run tests/motion-2d-render.test.ts` → scramble passed in the full run, Lottie and rise timed out connecting to the headless browser (slow machine). Both passed when run alone with `-t` (Lottie 108 s, rise 188 s). `npm run typecheck` clean; `npm run schema` leaves no diff. · Preview: none

The story is a task without Gherkin scenarios (`check-scenarios`: 0/0). The five acceptance criteria are the checklist, and each needs evidence.

## Scenarios (acceptance criteria)
| Criterion | Test (file) | Really checked? | Result |
|---|---|---|---|
| LottieLayer: a still and a full render give the same frame; with `sync: beat` one cycle is one bar | `tests/motion-2d-render.test.ts` "LottieLayer: --still 40 matches frame 40 of the full render…"; `tests/motion-2d.test.ts` "with sync: beat, one cycle lasts one bar…" | Yes. It goes through the real bundle and `renderStill`/`renderFrames`. It compares hashes of still 40 and render frame 40, checks the animation moves, and shows frame 70 equals frame 10 at 120 BPM (one 60-frame bar). The unit test uses literals (120 BPM, 2 s, 60 frames). | pass |
| No sidecar fails validation and names the file; the sidecar's `credit` is in the release credits | `tests/motion-2d.test.ts` "fails validation for a LottieLayer whose file has no sidecar, naming the file", "passes with its sidecar, and the release credits carry the sidecar credit", "flags a CC BY animation without its credit as a TODO" | Yes. It runs through `validateProject` and `releaseMediaCredits`, with literal messages and credits. | pass |
| KineticLyrics `rise`: first visible frame = sung start frame (±1); a shot without text fails with its id | `motion-2d.test.ts` "rise: each word's first visible frame…", "refuses a KineticLyrics shot without lyric text, naming its id"; render test "KineticLyrics rise…" | Yes. Start frames are the literals 15/30/45/60 (unit test) and 75/90/105/120 (render test, from the demo's word times). The render test checks the frame before is unchanged and the start frame differs. The error message is asserted in full. | pass |
| Two renders of a `scramble` frame are pixel-identical | render test "KineticLyrics scramble…"; unit test "scramble: the glyphs are a function of the seed…" | Yes. Two stills of frame 80 have the same hash, and frame 81 differs. | pass |
| Docs: `remotion-motion`, `storyboard`, `new-meme`, README, THIRD_PARTY; `npm test`, typecheck and schema green | The diff shows all five docs updated. Typecheck and schema were run. | The docs are present and match the implementation (props, defaults, the sidecar format, licence check before download). I did not rerun the full `npm test` (the implementer ran it once). The story's own tests pass. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Determinism (Remotion, no ticker) | yes | A paused timeline, `seek(frame/fps)`, `lazy:false`, and `random(seed)` for scramble. The render tests pass. | OK |
| Text from message catalogs | no | The validation messages follow the neighbouring components' inline English style. | OK |
| Journal entry per command | no | No new command; validation only. | OK |
| No personal data in logs | yes | The messages name only the shot and the file. | OK |
| Third-party licence notice | yes | THIRD_PARTY has lottie-web, `@remotion/lottie` and GSAP with its terms. | OK |
| Input robustness (validation must not accept what crashes the render) | yes | `tint: "constructor"` is accepted and then crashes the render; see the edge-case rows. | **not OK** |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| `LottieLayer` `tint: "constructor"` (or `toString`, `__proto__`, any `Object.prototype` name). `resolveColorToken` looks up `palette[token]` and returns the inherited function, so `validateMotion2d` (`resolveColorToken(...) === ''`) accepts it. `LottieLayer` then calls `tintLottie(data, <function>)` and the render throws `hex.trim is not a function`. I reproduced it. merge-blocker: server-error | Yes. The story says `tint` is "a style role", and validation must refuse what is not one (`tint "teal"` is refused). | **fix now**, with the conservative fix: in `validateMotion2d`, accept a tint only when it resolves to a string that matches a hex colour (reject, via the existing `tint "…" is no role…` error). Ideally `tintLottie` also ignores a non-string. |
| `KineticLyrics` `typography: "constructor"` (or `toString`, …) passes validation, because `style.typography[key]` finds the inherited property. The key is not in the style bible, but the rule "a typography key the style bible lacks is refused" is bypassed. Rendering falls back to the default font. merge-blocker: rule-bypass | Yes. The `typography "lyric"` refusal in the story's tests shows the rule. | **fix now**: check with `Object.hasOwn(style.typography, key)` in `validateMotion2d` (and the same in `KineticLyrics.tsx`). |
| A Lottie file that exists but is not valid Lottie JSON (broken JSON, no `fr`/`op`/`w`/`h`). `checkLottieFiles` only checks that the file and sidecar exist, so `validate` passes and the render stops in `cancelRender`. | No rule. The story names only the missing sidecar. | question: should `validate` parse the file and require `fr`, `op`, `w` and `h`? Default: yes, a small check, so the error surfaces at validation instead of mid-render. |
| `sync: beat` assumes four beats per bar because `timing.json` has no metre (documented in the README and the skill). A 3/4 song gets a cycle of 4 beats. | No. The story says "one bar at the song's tempo". | question: accept the 4/4 assumption (it is documented); default: accept. |
| A Lottie file with expressions (lottie-web's expression engine runs JS) from LottieFiles or the user; the file is rendered in headless Chrome on the user's machine. | No. | question: should the licence check in the skill also say "skip files with expressions"? Default: add one line to the skill. |
| The `rise` word that was sung before the shot starts shows from frame 0 (tested), and a shot longer than the line leaves the finished line on screen (no outro). | n/a | none; behaves as designed. |

## Verdict
**not accepted** – 2 merge blockers (one `server-error`, one `rule-bypass`), both small to fix in `validateMotion2d`. Everything else is in place: all five criteria have real tests that pass, and the docs match the code.

Counts: blocker 2, major 0, minor 0, question 3. Merge blockers: 2.
