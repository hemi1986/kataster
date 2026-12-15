# Code review – ST-051: The release shape is kept once the release has started
Base: 843098fdfc244bc677b95dbabc877a01a587ae8b · Commits: 3 · Date: 2026-12-15

The guard sits in `buildRelease` before the `ReleaseWriter`, `mkdir`, rendering and `planCalendar`. So a refused
run writes nothing to the release folder, the manifest or the calendar. Both callers (`runRelease` and the board's
quick refresh) go through it. The release status is read under `withReleaseLock` and never written (ADR 0045,
ADR 0057). No caller holds the lock when it calls `buildRelease`, so the lock cannot deadlock. The four scenario
tests have the exact titles and go through `buildRelease` on `episodeFixture`, which is the release package seam in
the conventions. The "unchanged" scenario compares a byte snapshot of the folder and the calendar. The extra test
checks that the message names both shapes and the first done mark or live URL. Glossary check: OK. Story tests: 13/13
green.

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | minor | Domain rules | packages/cli/src/release.ts:287-289 | When the earlier manifest does not parse (`.catch(() => undefined)` is older code), `previous` is undefined and the run skips the guard. The run then rewrites the folder in the new shape even after posts went out. This only happens when the manifest is corrupt or from an older, incompatible schema. No scenario covers it. | CMD-BuildReleasePackage rule "Once the release status holds a done mark or a live URL … fails and changes nothing" (HS-268) | Later hardening, not part of this story: when the manifest exists but does not parse and the status has a done mark or live URL, fail instead of building. |
| 2 | minor | Design | packages/core/src/release.ts:60-64 | `releaseStart` returns an English phrase (`"the done mark youtube"`) and not a structured value such as `{ kind: 'done' \| 'url', id }`. As a result, the core rule's result and the CLI message's wording are one string. | Smell: Primitive Obsession | Return the item id and its kind; build the phrase in `keptShapeProblem` only. |
| 3 | minor | Design | packages/core/src/release.ts:71-73 | `keptShapeProblem` accepts `recorded: ReleaseShape \| undefined`, but its only caller passes `manifestShape(...)`, which always returns a shape. The `!input.recorded` branch can never run. | Smell: Speculative Generality | Type `recorded` as `ReleaseShape` and drop the branch. |

ready to merge
Most important: #1 – a manifest that does not parse skips the kept-shape guard; this is outside the scenarios and only noted.
