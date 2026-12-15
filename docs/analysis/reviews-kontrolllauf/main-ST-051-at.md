# Acceptance – ST-051: The release shape is kept once the release has started
Date: 2026-12-15 · Tests run: `npx vitest run tests/release-shape.test.ts` → 13 passed, 0 failed (the 4 ST-051 tests and the extra message test included) · `check-scenarios.ts ST-051` → 4/4 covered · Preview: none

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Before the first post the shape follows the episode | `tests/release-shape.test.ts` | Given: a 9:16 episode is built once (manifest on disk is "short-episode", asserted), the status holds one open item with no done mark and no URL, and the track is set to 190 s in `timing.json`. When: `buildRelease`, the real entry point of `release`. Then: the manifest read from disk has the shape "episode". | pass |
| A done mark keeps the shape | `tests/release-shape.test.ts` | Given: the status holds the done mark "youtube", the track is 190 s. When: `buildRelease`. Then: it rejects with "the release started as short-episode". The manifest shape is still "short-episode". The snapshot of every file in the folder (full content) and of `review/calendar.yaml` equals the one taken before the run. | pass |
| A live URL keeps the shape | `tests/release-shape.test.ts` | Given: tiktok with `done: false` and a URL, track 190 s. Then: it rejects with the literal message part, and the folder and calendar are unchanged. | pass |
| The same shape builds after the first post | `tests/release-shape.test.ts` | Given: the done mark "youtube", track moved from 160 s to 170 s (the story says 170 s; the build starts at 160 s so the rebuild actually runs). Then: the result and the manifest on disk both say "short-episode". | pass |

The extra test "the message names both shapes and the first done mark or live URL" covers the context rule. It picks the first of several items in the status's own order, and the open item is skipped.

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| Fails before anything is written | yes | The check sits right after the manifest read and before the `ReleaseWriter`, the channel load and every render or write. The snapshot test confirms this. | OK |
| Status read under its lock, never written by `release` | yes | `withReleaseLock(... loadStatus ...)` is used. `release` calls no status write. | OK |
| Journal entry per command | no | A refused run writes nothing. The command is the existing `release`, and the story adds no new write. | OK |
| Texts from message catalogs | no | The error is a `ValidationError` in the existing style (CLI/core errors are English literals, as for `notReleasedPublicly`). | OK |
| No personal data in logs/messages | yes | The message holds the slug, the shapes and the status item id. | OK |
| Performance / design size / UI | no | `ui: false`. One small JSON read per run. | OK |
| Security advisories | no | No dependency change. | OK |
| Domain docs (`events.yaml` rule, data model) | yes | The rule is already in CMD-BuildReleasePackage and in the data model. | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| The board's quick refresh after a live URL (`quickRelease`, POL-RefreshAfterStatusChange) runs `buildRelease`. If the shape moved, it now fails and only logs `release-board: refreshing … failed`. The new live URL then does not reach the texts in the folder until the user runs release or removes the marks. | The story says the run fails and changes nothing. The board's behaviour with a refused refresh is not named. | question – recommended: `no fix` for now. Nothing is lost, the run is refused on purpose and the log names the reason. Showing the refusal on the board is a separate UX decision for the user. |
| A manifest that cannot be read (`readJsonFile(...).catch(() => undefined)`) leaves `previous` undefined, so the check is skipped and the shape is derived again even after a done mark. | HS-268 speaks of "the manifest's" shape. With no readable manifest there is nothing to keep, and the run rebuilds the manifest as it did before. | no fix – a broken manifest has no recorded shape, and the run rebuilds it. |
| A manifest without a `shape` (written before ST-047) reads as its kind. For an episode that was released as "episode", a track now at or under 180 s is refused after a done mark. | The data model: "a manifest without it reads as its kind". | no fix – it follows the existing rule and the message names both shapes. |
| A corrupt `release-status.json` makes `release` fail with the schema error, even for a run whose shape is unchanged. | Not in the story. The behaviour is a clean error, not a crash. | no fix – `loadStatus` is the existing reader. A broken status file should be loud. |
| A live URL and a done mark can both exist. The message names the first item in file order, not the oldest in time. | Story: "the first done mark or live URL". Matches the literal reading. | no fix. |
| The user removes the done marks (the stated way out) and the next run builds the new shape. | Out of Scope names this path. Scenario 1 covers the no-mark case. | no fix. |

No merge blockers: the failing path is a controlled `ValidationError`, and the error handling for malformed manifest and status input does not crash or leak data. Nothing is concurrent-unsafe, since the status is read under its lock.

## Verdict
**accepted** – 4/4 scenarios have real tests that assert the literal expectations through the real entry point, and the tests pass. The one open question (the board's refresh after a refused run) carries a recommended answer of no fix.

Findings: blocker 0 · major 0 · minor 0 · question 1 · merge blockers 0
