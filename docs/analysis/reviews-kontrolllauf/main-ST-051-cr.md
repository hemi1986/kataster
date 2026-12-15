# Code review – ST-051: The release shape is kept once the release has started
Base: 843098fdfc244bc677b95dbabc877a01a587ae8b · Commits: 3 · Date: 2026-12-15

| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | minor | Domain rules | packages/cli/src/release.ts:287-293 | The check runs only when `previous` parsed. A `manifest.json` that exists but does not parse is turned into `undefined` by the existing `.catch(() => undefined)`, so a started release skips the check. The run then rewrites the manifest with the new shape and plans the calendar again. Files are still not removed, because the writer has no earlier file list. | CMD-BuildReleasePackage rule "Once the release status holds a done mark or a live URL, a run whose release shape differs from the manifest's fails and changes nothing" (HS-268) | Take the conservative path. If `manifest.json` exists but does not parse and `releaseStart(status)` finds a start, fail with a `ValidationError` that names the unreadable manifest instead of building. |
| 2 | minor | Domain rules | packages/cli/src/release.ts:290 | The status is read under the lock as the story asks, but the lock is released before the long build. A done mark the board writes during a run that changes the shape does not stop that run. | AGG-ReleaseStatus "Every write takes the project's release lock"; HS-174 (the package build takes no lock – gap register) | no fix – keeping the lock for the whole build is HS-174's open gap and outside this story, which asks only for a locked read. |
| 3 | minor | Scope / behaviour | packages/cli/src/release-board-routes.ts:42-46,56-59 (not in diff) | The board runs a quick refresh after a live URL (POL-RefreshAfterStatusChange). It now fails with the kept-shape message whenever the project's shape moved before the first post. The failure goes only to `console.error`, so the board user sees nothing and the texts never get the live URL. | CMD-BuildReleasePackage description (POL-RefreshAfterStatusChange); ADR 0045 | no fix – the refresh's error path existed before this story and the story has no UI (`ui: false`). Showing refresh failures on the board is its own concern. |

No ADR, security or test-quality findings:
- The check sits before every write: no `mkdir`, render, calendar or writer call comes before it.
- The status is only read, under `withReleaseLock`. `release` never writes it.
- The four scenarios each have their exact test title and go through `buildRelease` (the public seam).
- The tests check the manifest on disk, and a snapshot of the folder plus `review/calendar.yaml` checks "unchanged". The message test covers both shapes and the first start item in status order.
- `check-language` passes.
- `releaseStart` also counts ticked checklist lines (`<event>#<line>`). That is conservative and matches the user's goal: a ticked line such as the custom thumbnail means a folder file has already gone out.

Verdict: ready to merge
Most important: #1 – an unreadable manifest still lets a started release change its shape. Small conservative fix.
