# Acceptance – ST-108: A workspace's local motion kit joins the motion registry
Date: 2026-12-15 · Tests run: `CORESLOPPER_RENDER_TESTS=1 npx vitest run tests/local-motion.test.ts tests/local-motion-render.test.ts tests/webpack-override.test.ts` → 24 passed, 0 failed (72 s; the two render scenarios run a real Remotion bundle and still); `npm run typecheck` green; `check-scenarios.ts ST-108` → 4/4 covered · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| A local component is a known motion component | `ST-108: A local component is a known motion component` (tests/local-motion.test.ts) | Given: a temp workspace with the demo project and a real `local/motion/manifest.ts` (`PulseCard: {}`), shot-001 edited to a motion shot of `PulseCard` in the real storyboard.yaml. When: `validateProject` runs with the workspace as cwd (the CLI entry). Then: validation resolves, the resolved shot keeps `PulseCard`, `motion.local` equals `['PulseCard']` and the registry holds the built-ins and `PulseCard`. Literals from the scenario. | pass |
| A local component with a built-in name is refused | `ST-108: A local component with a built-in name is refused` (tests/local-motion.test.ts) | Given: manifest naming `TitleCard`. When: `validateProject`. Then: rejects with `ValidationError` and the message `Motion component "TitleCard" is built in: local/motion/manifest.ts must not name it …`. Names the component and the file; the wording differs slightly from the scenario but carries each fact. | pass |
| A manifest name without a component is refused | `ST-108: A manifest name without a component is refused` (tests/local-motion-render.test.ts) | Given: real manifest with `PulseCard` and `ScoreBug`, real `index.ts` pairing only `PulseCard`. When: `renderProject` with `stillFrame` (real webpack bundle with the aliases). Then: rejects with `"ScoreBug" has no component in local/motion/index.ts`. The bundle path is exercised for real; opt-in `CORESLOPPER_RENDER_TESTS=1` (project convention, set in CI `ci.yml:103`). Pure-function cases for several missing/extra names sit in tests/local-motion.test.ts. | pass |
| Without a local motion kit nothing changes | `ST-108: Without a local motion kit nothing changes` (tests/local-motion-render.test.ts) | Given: workspace with the demo and no `local/motion/`. When: `validateProject`, then `renderProject` still. Then: registry equals `{ manifest: BUILTIN_MOTION, local: [] }`, still file exists and is non-empty. "As before" is checked as "renders without error and the registry is the built-in one"; no pixel comparison with a pre-change still. Adequate for the scenario. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Usable at design size, lists fast | no (ui: false, no list) | – | n/a |
| Every command writes its journal entry | no | conventions "Commands and events": there is no event journal; `validateProject` changes no state | n/a |
| Texts from the message catalogs | no | CLI error texts are inline `ValidationError` strings throughout the repo; the new ones follow that | OK |
| No personal data in logs | yes | messages contain only file names, component names and the error text of the workspace's own module | OK |
| Typecheck, boundaries | yes | `npm run typecheck` green; the remotion side imports only from `@coreslopper/core/browser` | OK |
| Registry loaded first, refusal stops the run before any check | yes | `validateProject` calls `loadMotionRegistry()` before `loadProject`; render, QA, contact sheets, review-apply all go through `validateProject` | OK |
| Registry read by validation and renderer only through one merge | yes | `mergeMotionRegistry` is used by both `local-motion.ts` (Node) and `withLocalMotion` (bundle); `StoryboardContext.motion` defaults to the built-in registry | OK |
| Security advisories | no change of dependencies in this story | – | n/a |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| Manifest is `null`, `undefined`, a list, has a misspelt flag, a props value that is no schema, or throws on import | yes – "A manifest whose default export is not a motion manifest is refused, naming the file"; covered by `it.each` tests and probed by me (`null`/`undefined` give a `ValidationError`, no crash) | covered, no action |
| Names that differ only in case or whitespace from a built-in (`titlecard`, `" TitleCard"`, `"TitleCard "`), or that are no identifier (`__proto__`, `constructor`, empty string) are accepted as new local components (probed) | no rule names a name format. Lookups are exact (`Object.hasOwn`), so nothing is overridden and the built-in `TitleCard` stays untouched – no uniqueness bypass. A look-alike such as `"TitleCard "` would, however, make a storyboard typo `"TitleCard "` valid | question – default answer: accept only bare identifiers (`/^[A-Za-z][A-Za-z0-9]*$/`), refuse the rest by the existing "not a motion manifest" path. The story says "component names stay bare", which points that way. Not a merge blocker: no invariant is broken |
| `local/motion/index.ts` without `manifest.ts` | partly – the story is silent; implementation refuses in validation and bundle, named with both files, tested | covered, no action |
| A workspace `index.ts` that exports a component the manifest does not name (the reverse of scenario 3) | yes – context: "must name the same components"; the bundle refuses, naming it (`withLocalMotion`, unit-tested) | covered, no action |
| Long-running process (board) after editing the manifest | not in story; handled with an mtime query on the import URL, tested | covered, no action |
| Local overlay components get no props check in `validateProdkit` | yes – out of scope, ST-109/ST-110 | no action |
| npx CLI on plain Node without workspace `tsx` | not in story; falls back to the workspace's `tsx`, otherwise a `ValidationError` naming the file | covered, no action |
| German-language texts | CLI messages are English throughout the repo | no action |

## Verdict
accepted

No scenario is missing a real test, no test fails, no rule is violated and there is no merge blocker. Findings: one question (name format of local components, default given above).
