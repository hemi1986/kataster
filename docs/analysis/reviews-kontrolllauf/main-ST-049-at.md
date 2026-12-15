# Acceptance – ST-049: A horizontal episode of up to 3 minutes posts its vertical version as its one Short
Date: 2026-12-15 · Tests run: `npx vitest run tests/release-vertical-version.test.ts tests/short-form.test.ts` → 8 passed, 0 failed; plus `tests/release-folder.test.ts tests/release-short-episode.test.ts tests/publish*.test.ts` (10 files) → 194 passed; `tsc --noEmit` clean · Preview: none

## Scenarios
Traceability: `check-scenarios.ts ST-049` → 4/4 covered.

| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| The vertical version is the one Short | `tests/release-vertical-version.test.ts` | Given: horizontal fixture, track 150 s, 9:16 render probed at 150 s. When: `buildRelease` (the command's function). Then: the folder's only `.mp4` in `shorts/` is `shorts/demo-episode-9x16.mp4` (literal); manifest `kind: short`, `source: renders/9x16.mp4`, `measured.duration` is 150 (literal). The duration is the fake probe's value, so it shows that the entry carries the render's length, not that a real file lasts 150 s. | pass |
| Cut Shorts stay out of the folder | same | Two cut Shorts with thumbnails are on disk. Then: the folder's Shorts and the manifest's `short` files are exactly the vertical version. The cut Shorts' thumbnails are not checked, but the manifest assertion covers `short-thumbnail` files only through the `short` kind. | pass |
| The main video keeps its three thumbnails | same | Then: the plan's post `youtube` has `thumbnails/thumb-1..3.jpg` as `thumbnail` and `alt`, in order. | pass |
| A horizontal episode over 3 minutes keeps its cut Shorts | same | 200 s with two cut Shorts. Then: the folder holds exactly both cut Shorts and no vertical version. | pass |

Extra tests, not required: the 180.02/180.06 s tolerance, shared by shape, Reel and vertical version (`tests/short-form.test.ts`), and the calendar command planning the vertical version (`tests/release-vertical-version.test.ts`).

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| One rule for "up to 3 minutes" (0.05 s) in shape, Reel, vertical version and `publish` | yes | `packages/core/src/short-form.ts`; `release.ts`, `release-plan.ts`, `publish.ts` use `upToThreeMinutes`. QA's Short check (`release-files.ts` `shortProblems`, 60 s) does not. | **no** – see edge case 1 |
| Release and QA apply the same checks (HS-172) | yes | A probe run built a 150 s horizontal episode with `release`, then ran `releaseChecks`. `Release Shorts` is `FAIL: shorts/demo-episode-9x16.mp4: 150.0 s, limit 60 s`. `release` itself reports no error. | **no** |
| Calendar plans the vertical version, not cut Shorts | yes | `release-calendar.ts` passes `[slug]`; extra test. | yes |
| Journal entry per command | n/a – `release` is unchanged in this respect | – | – |
| Texts from message catalogs | the new TODO texts in `release.ts` are English literals, like the neighbouring TODOs | consistent with the existing TODO lines | yes |
| Personal data in logs, security advisories | n/a – no input, log or dependency change | – | – |
| Design size, list speed | n/a – no UI | – | – |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation: fix now / question |
|---|---|---|
| 1. `qa` / `releaseChecks` fails the vertical version: `Release Shorts` is `FAIL` with "150.0 s, limit 60 s" (`SHORT_MAX_SECONDS` in `release-files.ts:11,65`), and "1 of 3" would be a TODO. Every correct package of this shape fails QA, and the qa-export stage with it. | Yes: the one-"up to 3 minutes" rule of the story's Context; `AGG-ReleasePackage` invariant "the release command and QA apply the same checks" (HS-172); `CMD-CheckRelease` expects the assets of the release shape. | **fix now.** In the QA Shorts check of a horizontal episode up to 3 minutes, expect exactly the one vertical version, use `upToThreeMinutes` instead of 60 s, and don't ask for 3 Shorts. Add a test with the scenario's literals. |
| 2. `review/upload.yaml` still lists cut Shorts, e.g. `E1-hook`. For a horizontal episode up to 3 minutes, `release-plan.ts:289-292` still plans `short:E1-hook:*` posts with no file, beside the vertical version. A short episode ignores the upload data's Shorts. | Partly: the story says the upload data's one Short entry carries the vertical version's texts, and no test covers it. | question → recommend: ignore the data's Shorts whose name is not the slug, as for a short episode. Add a test for the entry named by the slug carrying its texts (title, TikTok, Instagram). |
| 3. No 9:16 derivative in `formats`, or a stale 9:16 with `--no-render`. | Handled in code: a TODO, and an earlier copy is kept (HS-167). No test. | no fix – behaviour follows the existing rules; a test would still be useful. |
| 4. A project that was a horizontal episode up to 3 minutes and grows past 180 s. | Release shape rule (HS-268) only covers a started release; the folder is rebuilt, the vertical version is removed as a file an earlier run wrote. | no fix – consistent with the manifest invariant. |
| 5. Merge blockers (malformed input, authorization, injection, rule bypass) | No new input path or command; durations come from the project's timing. | none found |

## Verdict
**not accepted.** Scenarios and tests are sound and green, but a correctly built vertical-version folder fails the project's own QA (edge case 1, a violated release/QA consistency rule), so the story isn't done. After case 1 is fixed with a test, the story is `accepted with remarks` (case 2 decided as recommended).

Merge blockers: 0.

Findings: blocker 1 · major 0 · minor 0 · question 1 · merge blockers 0
