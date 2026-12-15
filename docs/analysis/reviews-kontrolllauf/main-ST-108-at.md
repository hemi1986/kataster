# Acceptance – ST-108: A workspace's local motion kit joins the motion registry
Date: 2026-12-15 · Tests run: `npx vitest run tests/local-motion.test.ts tests/webpack-override.test.ts` → 22 passed, 0 failed; `CORESLOPPER_RENDER_TESTS=1 npx vitest run tests/local-motion-render.test.ts` → 2 passed, 0 failed (real bundle and still); `tsc --noEmit` clean · Preview: none (ui: false)

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A local component is a known motion component | `ST-108: A local component is a known motion component` (tests/local-motion.test.ts) | Given: temp workspace with a real `local/motion/manifest.ts` naming PulseCard and a storyboard edited to a motion shot of PulseCard. When: `validateProject`. Then: it resolves, the resolved shot keeps "PulseCard", `motion.local` equals `['PulseCard']`, and the merged manifest holds the built-ins and PulseCard. Literals come from the scenario. | pass |
| A local component with a built-in name is refused | `ST-108: A local component with a built-in name is refused` (same file) | Manifest names TitleCard. `validateProject` rejects with `ValidationError` and the message `Motion component "TitleCard" is built in: local/motion/manifest.ts must not name it…`. This is a different wording from the scenario ("is a built-in motion component") but it carries the same three facts: the name, the file and "built in". | pass |
| A manifest name without a component is refused | `ST-108: A manifest name without a component is refused` (tests/local-motion-render.test.ts, gated by `CORESLOPPER_RENDER_TESTS=1`) | Given: manifest with PulseCard and ScoreBug, and a component module pairing only PulseCard. When: `renderProject` with `stillFrame`, so a real webpack bundle goes through the alias. Then: it rejects with `"ScoreBug" has no component in local/motion/index.ts`. Pure-function variants are in local-motion.test.ts. I ran it with the flag and it passed. | pass (skipped without the env flag, as with every render test in the project) |
| Without a local motion kit nothing changes | `ST-108: Without a local motion kit nothing changes` (render test) | Given: demo workspace with no `local/motion/`. When: `validateProject` and then `renderProject` of a still. Then: `motion` equals `{ manifest: BUILTIN_MOTION, local: [] }`, and the still file exists with size > 0. "As before" is shown by the registry being identical to the built-ins and the render succeeding. | pass |

Traceability: `check-scenarios.ts ST-108` → 4/4 covered.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Design size, lists with realistic data | no (`ui: false`, no list) | – | n/a |
| Journal entry per command | no | Loading the registry changes no state, and no other story command journals a read. | n/a |
| Texts from the message catalogs | partly | Domain `ValidationError`s are inline English, as in the rest of core. No UI text. | OK |
| No personal data in logs | yes | Messages name only component names and workspace-relative files. | OK |
| Untrusted input (manifest from a workspace) | yes | Manifest checked with a strict zod schema. null, number, string, list and a misspelt flag give `ValidationError` (probed). An unloadable module gives `could not be loaded: …`. | OK |
| Types and lint | yes | `tsc --noEmit` clean. | OK |
| Docs of the change | yes | `packages/remotion/README.md` and the data model cover the alias. | OK |
| Security advisories | not touched by this story | – | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| Local names that are not component names: `""`, `"TitleCard "` (trailing space), `"Title Card"`, `"titlecard"`, `"constructor"`, `"__proto__"` as a JSON key. I probed all of them, and the manifest schema accepts every one. `mergeMotionRegistry` stays safe because it uses `Object.hasOwn` and spread. A near-clone of a built-in name (`titlecard`, `TitleCard `) is a different name everywhere, because shot validation matches exactly, so there is no silent override. The story says "one name is one component" and "names stay bare", and it sets no format. | no | question – recommend: refuse a manifest name that is not an identifier (`/^[A-Za-z][A-Za-z0-9]*$/`) in `localMotionManifest`, the same `invalid` path. A name that is empty or has spaces cannot be a React component and gives confusing "Known:" lists. Not a blocker: nothing breaks and nothing is overridden. |
| Both `local/motion/manifest.ts` and `index.ts` missing the same component. | yes, covered by the story and the unit tests | covered |
| Manifest names a component, but `index.ts` is absent (validation passes, render refuses). | yes: "the bundle refuses it at load, naming each missing one" | covered by the unit test `withLocalMotion(…, null)` |
| Validation only reads the manifest, so a manifest/component mismatch shows up only at render or Studio start, not in `validate`. | yes, by design (story Context: the types catch it in the workspace's typecheck, the bundle refuses it at load) | no fix – decided in the story |
| `local/motion/` in a workspace whose npx CLI runs on plain Node without tsx. | covered by a fallback to the workspace's tsx (`local-motion.ts`) | no fix – works as designed; the fallback is not exercised by a test, because the repo's own runner is tsx |
| Every lifecycle state, other roles, other language. | n/a: no entity lifecycle, no roles, no UI text. | no fix – n/a |

Merge blockers: none (probed: null, number, string, list and `undefined` default exports; the throwing module; the built-in clash; names with spaces, case and `__proto__`).

## Verdict
accepted with remarks – all 4 scenarios have real tests that check their Given, When and Then, and they pass (the two render tests only with `CORESLOPPER_RENDER_TESTS=1`). The one remark is the question above about the format of local names.

Findings: blocker 0, major 0, minor 0, question 1. Merge blockers: 0.
