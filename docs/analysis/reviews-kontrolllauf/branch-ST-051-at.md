# Acceptance – ST-051: The release shape is kept once the release has started
Date: 2026-12-15 · Tests run: `npx vitest run tests/release-shape.test.ts` → 13 passed, 0 failed; `npx vitest run tests/release` → 197 passed (17 files); `npx tsc --noEmit` clean · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Before the first post the shape follows the episode | `ST-051: Before the first post the shape follows the episode` (tests/release-shape.test.ts) | Given: the first run writes a short-episode manifest (asserted from disk), status holds only an open item, the track is set to 190 s in timing.json. When: `buildRelease`, the real entry. Then: manifest on disk has shape "episode". | OK |
| A done mark keeps the shape | `ST-051: A done mark keeps the shape` | Given: short-episode manifest, `youtube` done, track 190 s. When: `buildRelease`. Then: rejects with "the release started as short-episode"; every file of the release folder (content) plus `review/calendar.yaml` equals the snapshot from before; the manifest still reads short-episode. | OK |
| A live URL keeps the shape | `ST-051: A live URL keeps the shape` | Given: `tiktok` with a URL and `done: false`. Same When/Then as above, with the snapshot comparison. | OK |
| The same shape builds after the first post | `ST-051: The same shape builds after the first post` | Given: short episode of 160 s, `youtube` done, track set to 170 s. When: `buildRelease`. Then: result and manifest on disk both have "short-episode". The scenario says 170 s; the test starts at 160 s and moves to 170 s, so the run really goes through the kept-shape check. | OK |

Extra test (not a scenario): the message names both shapes and the first done mark or live URL (`live URL of x`, then `episode`). It covers the story's context rule.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Fails before anything is written | yes | The check sits right after the manifest is read and before `ReleaseWriter`, the stale-format rendering and the calendar. The only side effect is the short release-lock file, which is removed again (`file-lock.ts`). | OK |
| Status read under its lock, `release` never writes it | yes | `withReleaseLock(... loadStatus ...)` in `buildRelease`; no status write added. | OK |
| Board refresh (POL-RefreshAfterStatusChange) | yes | `scheduleRefresh` in `release-board-routes.ts` catches the error and logs it; the board does not crash. | OK |
| Texts from message catalogs | n/a | The project's `ValidationError` messages are inline English strings, as the neighbouring release errors are. | OK |
| Journal entry, UI, list performance | n/a | No new command, no UI, no list. | OK |
| Personal data in logs | no | The message holds the slug, the shape names and a post id. | OK |
| Domain docs | yes | The rule is already in `events.yaml` (CMD-BuildReleasePackage) and `data-model.md`. | OK |
| Typecheck and the neighbouring release tests | yes | tsc clean; 197 release tests pass. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| A malformed `release-status.json` makes `loadStatus` throw a schema error (no change on disk). | No rule. It is a file on disk, not client input, and nothing is written. | remark – no action |
| A manifest from before ST-047 has no shape and reads as its kind (`episode`). A vertical episode of ≤180 s with a done mark then fails with "started as episode". | data-model: "a manifest without it reads as its kind", so this is consistent. | question – is a failure acceptable for such old releases? The user removes the done marks, as the Out of Scope section says. |
| The "first" done mark or live URL is the first in the status file's key order, not the earliest in time. | The story says only "the first". | remark – no action |
| The manifest is unreadable (`.catch(() => undefined)`), so the check is skipped. | No rule. | remark – no action |
| A done mark exists but there is no manifest yet: the run builds with the project's shape. | Nothing is kept, so there is no shape to keep. | remark – no action |

No merge blockers.

## Verdict
accepted with remarks

Findings: blocker 0, major 0, minor 4, question 1 · merge blockers 0
