# Acceptance – ST-049: A horizontal episode of up to 3 minutes posts its vertical version as its one Short
Date: 2026-12-15 · Tests run: `npx vitest run tests/release-vertical-version.test.ts tests/short-form.test.ts` → 8 passed, 0 failed (plus one throw-away probe of `releaseChecks` on the built folder, removed again) · Preview: none

Traceability: `check-scenarios.ts ST-049` → 4/4 scenarios covered.

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| The vertical version is the one Short | `tests/release-vertical-version.test.ts` | Given: horizontal fixture of 150 s, 9:16 probe of 150 s. When: `buildRelease` (the command's function). Then: the disk tree holds exactly `shorts/demo-episode-9x16.mp4` and the manifest entry has duration 150 (literal). The duration is the probe's value, which the fixture sets; there is no real render. | pass |
| Cut Shorts stay out of the folder | same | Two cut Shorts are written to `renders/shorts`; disk tree and manifest list only the vertical version. | pass |
| The main video keeps its three thumbnails | same | The plan's post `youtube` carries `thumb-1..3.jpg` (literals). | pass |
| A horizontal episode over 3 minutes keeps its cut Shorts | same | 200 s with two cut Shorts; both are in the folder and the vertical version is not. | pass |

## Definition of done
| Item | Applies | Evidence | OK? |
|---|---|---|---|
| One "up to 3 minutes" rule shared by this path, release shape, Reel, `publish` | yes | `short-form.ts`; `publish.ts`, `release-plan.ts`, `release.ts` use it; `short-form.test.ts` covers 180.02 s and 180.06 s | OK |
| QA applies the same rule to the Short in the folder | yes | `release-qa.ts` → `shortProblems` still has a hard 60 s limit (`release-files.ts:11,65`). The probe shows `Release Shorts: FAIL – shorts/demo-episode-9x16.mp4: 150.0 s, limit 60 s`. So `qa-export` fails every release this story produces. See the first row below. | **not OK** |
| Every command writes its journal entry; texts from message catalogs; no personal data in logs | partly | No new command and no new user-facing catalog text beyond TODO strings, which follow the existing TODO style in `release.ts` | OK |
| Upload data's one Short entry carries the vertical version's texts | yes | The plan uses the Short named by the slug (`shorts.demo-episode.tiktok` TODO when missing). No test for the texts. | remark |
| Calendar and release use the same Short list | yes | `release-calendar.ts` plans `[slug]`; the extra test "plans the vertical version…" covers it | OK |

## Edge cases not covered by the story
| Case | Expected by a rule? (cite) | Recommendation |
|---|---|---|
| The release QA check `Release Shorts` fails the vertical version (150 s > 60 s); a clean `qa-export` is no longer possible for this shape. Also its PASS text says "3 Shorts … at most 60 s", and a single Short reads as "TODO 1 of 3". | Yes: Context says the vertical version "is the episode's one Short … placed as `shorts/<slug>-9x16.mp4`", and "up to 3 minutes is one core rule … shared by … publish"; an invariant says the release command and QA apply the same checks (AGG-ReleasePackage). The release folder is not valid under QA. | **fix now** – in `releaseChecks` allow up to `SHORT_FORM_MAX_SECONDS` (via `upToThreeMinutes`) for the vertical version, keep 60 s for cut Shorts, and expect one Short, not three, for this shape. |
| A 9:16 render whose measured length is over 180.05 s while the episode track is ≤ 180.05 s (the render is a few frames longer) | The tolerance applies to both; `publish` would refuse it as a Short | question – the default is to leave it, `publish` reports it |
| A horizontal episode without `9:16` in `formats.derivatives` | Handled: TODO "add 9:16 to formats.derivatives" | none |
| A vertical version that was released, and the episode is later edited above 180 s (shape changes) | Rule HS-268 pins the shape once a done mark or live URL exists | none |
| Vertical version's thumbnail and TikTok cover are missing | TODO, not an error – the same as for other Shorts | none |

## Verdict
**not accepted** – one gap: QA's Short check still has a 60 s limit, so the vertical version this story places in the release folder fails `Release Shorts` (a violated rule). The four scenario tests are real and pass. No merge blockers.

Findings: blocker 1, major 0, minor 1 (no test for the texts of the vertical version's upload entry), question 1, merge blockers 0.
