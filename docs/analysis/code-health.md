# H1 – Does a ranking of files predict fixes?

Task H1 of [the code health plan](../plans/code-health.md) · measured 2026-12-26 · complete: 8 repositories

Script: [`measure-code-health.mjs`](measure-code-health.mjs). It reads clones through git only.

## Method

- Four cuts per repository, 12, 24, 36 and 48 months before `HEAD`. Files are ranked by what was known at the cut (window: 180 days, 365 days
  or everything), then the fixes of the following 12 months are counted. A fix is a commit whose subject says fix or bug and not typo, docs,
  tests, CI, dependencies and the like, with at most 30 source files.
- **Main measure, fixed beforehand:** share of the fixes in the first files that together hold 20 % of the lines. Random order gives 20 %.
- **Rule, fixed beforehand:** a ranking ships only with at least 1.5 × random and better than *size* in most repositories.
- Added **after** seeing the first results, so exploratory: how many of the first 10 files got a fix. *Commits ÷ size* is exploratory too.
- Changed while measuring: `integration/` folders count as tests (seen in `nest`, before the other repositories were measured).

| Repository | Head | Commits | Files (mean) | Fix commits | Fixed files | On files not there at the cut |
|---|---|---|---|---|---|---|
| caddyserver/caddy (Go) | `5d7ae8ca` | 2,921 | 197 | 162 | 218 | 14 |
| celery/celery (Python) | `a81ddb86e` | 13,601 | 175 | 250 | 346 | 8 |
| clap-rs/clap (Rust) | `275db34e` | 9,269 | 121 | 233 | 230 | 136 |
| jenkinsci/jenkins (Java) | `b0b2c4fc41` | 39,191 | 1,327 | 146 | 175 | 26 |
| nestjs/nest (TypeScript) | `ae947f4d26` | 23,194 | 583 | 1,247 | 1,703 | 314 |
| rubocop/rubocop (Ruby) | `e60a2a5e4` | 18,455 | 837 | 696 | 836 | 74 |
| saleor/saleor (Python) | `30e96205b` | 22,746 | 918 | 358 | 704 | 80 |
| medusajs/medusa (TypeScript) | `3cc37a3372` | 11,834 | 3,978 | 2,208 | 3,183 | 3,339 |

## Result: fixes found in 20 % of the lines (%)

Window 180 days, random is 20 (clap 21):

| Repository | size | commits | size × commits | relative churn | mean depth | commits ÷ size |
|---|---|---|---|---|---|---|
| caddy | 22 | 28 | 24 | 24 | 24 | 28 |
| celery | 31 | 36 | 35 | 35 | 21 | 30 |
| clap | 2 | 7 | 2 | 31 | 30 | 43 |
| jenkins | 7 | 35 | 30 | 37 | 16 | 38 |
| medusa | 12 | 28 | 22 | 30 | 12 | 41 |
| nest | 21 | 30 | 28 | 30 | 26 | 28 |
| rubocop | 26 | 37 | 31 | 29 | 20 | 28 |
| saleor | 16 | 24 | 20 | 29 | 17 | 33 |
| **mean** | 17 | 28 | 24 | **31** | 21 | 34 |
| ≥ 1.5 × random | 1/8 | 4/8 | 2/8 | 4/8 | 0/8 | 5/8 |
| better than size | – | 8/8 | 7/8 | 8/8 | 6/8 | 7/8 |

Means of the other windows: 365 days 17 · 27 · 22 · 31 · 21 · 35; whole history 17 · 24 · 22 · 28 · 21 · 30.
In `medusa` half of the fixes hit files that did not exist at the cut; no ranking can find those.

*Size* finds 2 % in `clap` because its largest files are mostly doc comments; checked by hand, no error of the script.

## Exploratory: how many of the first 10 files got a fix (%, window 365 days, mean lines per file in brackets)

| Repository | any file | size | commits | size × commits | relative churn | commits ÷ size |
|---|---|---|---|---|---|---|
| caddy | 19 | 70 (1142) | 70 (932) | 70 (1047) | 15 (155) | 8 (69) |
| celery | 20 | 70 (995) | 83 (710) | 80 (888) | 35 (166) | 30 (79) |
| clap | 21 | 60 (1978) | 57 (1552) | 63 (1891) | 30 (209) | 13 (85) |
| jenkins | 3 | 20 (4793) | 50 (1761) | 52 (2613) | 10 (90) | 3 (15) |
| medusa | 13 | 60 (2156) | 55 (841) | 80 (1839) | 5 (23) | 0 (2) |
| nest | 17 | 70 (662) | 63 (346) | 83 (548) | 23 (57) | 3 (13) |
| rubocop | 13 | 40 (453) | 43 (275) | 40 (366) | 15 (90) | 23 (62) |
| saleor | 13 | 85 (1919) | 73 (1272) | 80 (1733) | 13 (118) | 5 (12) |

## Reading it

- **Size × commits, the ranking the plan recommended, fails the rule.** So does *commits* on the mean (1.4 × random), though it beats
  size everywhere. Mean depth is worthless.
- **Only relative churn passes, barely** (about 1.5 ×, in 4 of 8 repositories). As a list of 10 files it is useless: small files, hardly more often
  fixed than any file. Dividing by size is favoured by a measure with a line budget.
- The two measures disagree. In a list of 10, size × commits does best, but beats plain size in only 5 of 8 repositories.
- History carries a signal, as the literature says, but in these repositories it is weak.

## Pairs that change together

Found in the 12 months before a cut; *kept* is how often the partner changed too when the rarer file changed in the year after.
Support ≥ 5 and share ≥ 0.5: caddy 11 pairs, 41 % · clap 98, 40 % · jenkins 4, 100 % · medusa 362, 33 % · nest 6, 39 % · rubocop 7, 29 % · saleor 141, 38 % ·
celery none. A higher share (0.7) helps a little in clap (58 %) and saleor (42 %).

**By hand:** the up to 10 strongest pairs of the last year, 26 in five repositories (celery and clap had none), judged from paths and commit
subjects by the agent, not by a maintainer: about 22 real, 4 doubtful (`saleor`: two pairs with `order/utils.py`, `core/enums.py` with
`types/common.py`; `nest`: the two `param.utils.ts`, mostly formatting commits). 11 pairs have no direct import by file name. The best find:
the two `multer.utils.ts` of `nest`, near-twins in two packages, changed together 12 times.

`medusa`, 10 more pairs, judged from the paths alone: all plausible, among them two lists of currencies in two packages. Five of them are the
rules of one lint plugin and their registry – true, and of no use to anyone.

So coupling names real dependencies that imports do not show, but in a quiet repository it says nothing.

## Open

The decision on H2 and H3 is the user's; the proposal is in section 9 of the plan.
