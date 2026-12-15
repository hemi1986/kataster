# Code review – ST-090: Lottie animations and GSAP kinetic lyrics as motion components
Base: f8f6b0dd · Commits: 7 · Date: 2026-12-15 · Round 2 (fix pass f579ce3b..HEAD)

Round 2. `tests/motion-2d.test.ts` and `tests/motion-fx.test.ts` are green (39 tests). `check-language.ts` passes. I ran
the opt-in bundle test (`CORESLOPPER_RENDER_TESTS=1 … -t "light lottie-web"`) and it is green: the render bundle
resolves `lottie-web` to `lottie_light.js` and contains no `eval(`.

What round 2 fixed from round 1:
- #1: expressions are refused, linked image assets are refused, and the bundle uses the light player.
- #2: malformed JSON and a missing or wrong `fr`/`op`/`w`/`h` are refused, and there are tests for these and for a missing file.
- #3: `motion-props.ts` now owns which component owns which key. A shared `preset` must name its owner through `motion.component`, and there is a VFX + Lottie test.
- #4: the release reads only `LOTTIE_SRC` paths and adds a TODO for shots with invalid props.
- #5: the handle is released on unmount.
- #6: there is a `buildVideoProps` test.
- #7: the function is renamed.
- #8: the unused export is deleted.
- #10: the GSAP wording is fixed.

Still open: #9, #11 and #12 had no change and no `no fix` note. The light player also has a remaining path to the network (#1 and #2 below).

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | blocker | merge-blocker: injection | packages/core/src/motion-2d.ts:214 (`lottieFileProblem`); node_modules/lottie-web/build/player/lottie_light.js:6246-6292 | The light player has no expression engine, but it still loads the fonts a Lottie file names. For each `fonts.list[]` entry with an `fPath`, `addFonts` does one of the following, based on `fOrigin`: <br>• `p`: writes `@font-face {font-family: <fFamily>; … src: url('<fPath>')}` into a `<style>` element. <br>• `g`: appends `<link rel=stylesheet href=<fPath>>`. <br>• `t`: appends `<link rel=stylesheet href=<fPath>>`. <br>So an untrusted file from LottieFiles makes the render browser fetch URLs the file chooses (a tracking ping, and a font or stylesheet that can change between renders). `fFamily` and `fPath` also go into CSS text unescaped, so `fFamily: "x;} @import url(https://…);"` injects arbitrary CSS. `lottieFileProblem` checks `assets[].p` but not `fonts`, so `validate` passes such a file. This is the same class as the linked image in round 1 #1. | Security (untrusted input reaches CSS/HTML unescaped, render reaches the network); ADR-0007 (determinism) | Conservative fix in `lottieFileProblem`: refuse a file whose `fonts.list[]` has any entry with a non-empty `fPath`. Glyphs embedded in `chars` and fonts without a path still work. Also refuse an `fFamily` with characters outside `[A-Za-z0-9 _-]`. Name the font in the message ("export it with glyphs or without linked fonts"). Add a test next to the expression and image cases, and add one clause to the README and the skill. |
| 2 | blocker | merge-blocker: server-error | node_modules/lottie-web/build/player/lottie_light.js:6247; packages/core/src/motion-2d.ts:214 | When a font has origin `p` and an `fPath`, the player builds `document.querySelectorAll('style[f-forigin="p"][f-family="' + fFamily + '"]…')`. An `fFamily` that contains `"` (or `]`) makes the selector invalid, and `querySelectorAll` throws a `SyntaxError` inside lottie-web during the render. That ends a render whose `validate` was green, which is the crash-after-green-validation case of round 1 #2. | Merge-blocker rule (crash on input a client can send); ADR-0040 (storyboard checked as a whole before render) | Same check as #1: refusing `fPath` makes this branch unreachable. The `fFamily` character check also guards it. Add a test with `fFamily: 'a"b'` that `validate` refuses. |
| 3 | minor | design | packages/core/src/motion-fx.ts:2-4, packages/core/src/timing.ts:17 | `motion-fx.ts` re-exports `renderedMotionComponents` from `motion-props.ts`, so `timing.ts` still imports it through `motion-fx`. `browser.ts` and `index.ts` now `export *` the same function from two modules. | Smell: Middle Man | Import it from `./motion-props.js` in `timing.ts` (and wherever else it is used) and delete the re-export. |
| 4 | minor | design | packages/core/src/motion-2d.ts:167, packages/remotion/src/lib/lottie.ts:35 | Round 1 #9 is still open. `placeBox` is a general layout helper: `KineticLyrics` imports it from `lib/lottie`. `LottieSourceSchema` repeats the provenance fields of `OpenverseSourceSchema` in another module. Neither has a change or a `no fix` note. | Smell: Feature Envy / Duplicated Code; codebase-design (locality) | Move `placeBox` to `packages/remotion/src/lib/layout.ts` (small). Shared provenance schema: `no fix – merging the two sidecar schemas touches Openverse code outside this story`, unless the developer wants to do it now. |
| 5 | minor | language | docs/glossary.md:187 | Round 1 #11 is still open. The story adds a second provenance sidecar (`assets/lottie/<name>.source.yaml`) that has its own schema and its own release TODOs, but the glossary defines only **Openverse Sidecar**. The docs, skills and messages say "provenance sidecar" for both kinds. | Glossary | Add a **Lottie Sidecar** entry, or widen the existing entry into **Provenance Sidecar** with the two kinds. |
| 6 | minor | docs / domain | packages/core/src/motion-props.ts:13-14, workspace/.claude/skills/remotion-motion/SKILL.md:84 | `LottieLayer` and `KineticLyrics` both own `position`. In a mixed shot, both layers therefore read the same `position`, so the animation and the lyric line are always placed at the same spot. The ownership module handles `preset` as contested but `position` silently as shared. The skill only mentions the shared `preset`, so the motion agent will set one `position` and expect it to apply to one layer. | Smell: hidden coupling; story ("motion shot or mixed layer") | Smallest fix: one sentence in the skill (and a comment in `MOTION_PROP_KEYS`) saying that `position` is shared by a Lottie layer and a lyrics layer in one shot. |
| 7 | question | domain rule | packages/remotion/src/lib/lottie.ts:17, packages/remotion/README.md:16, workspace/.claude/skills/remotion-motion/SKILL.md:100 | Round 1 #12 is still open. With `sync: beat`, the cycle counts from the shot's first frame, not from a downbeat, and the bar is fixed at four beats. A shot that starts partway through a bar loops off the bar grid. | Story ("`beat` stretches one animation cycle to one bar") | Recommendation, which decides the question: keep the cycle relative to the shot and document it. Add to the README and the skill: "the cycle starts on the shot's first frame; start the shot on a downbeat to stay on the bar grid; a bar is four beats". Aligning the phase to `timing.downbeats` can be a later change if a user asks for it. |

Security pass, the parts that hold:
- `LOTTIE_SRC` limits `src`, and the release now reads only sidecars of paths that match it.
- `lottieFileProblem` refuses expressions (with a broad match: any string `x`), and refuses assets that are not `data:` URIs.
- The light player has no `eval`/expression engine. The bundle test verifies this.
- `KineticLyrics` writes the text through `textContent`.

The open gap is the font loading of the light player (#1/#2).

Verdict: fix blockers first.
Most important finding: #1. Lottie fonts with an `fPath` still make the render browser fetch URLs the file chooses, with `fFamily` injected into CSS unescaped. Refusing a linked font in `lottieFileProblem` closes both #1 and #2.
