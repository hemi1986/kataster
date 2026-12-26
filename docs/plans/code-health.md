# Plan: code health, measured without a model

Status: **accepted by the user on 2026-12-26 with the recommendations of section 8**; H0, H1, H2, H4 and H5 are done, see section 9 · base `main` @ `d6258cf` (after 0.21.0)

The question: how can the health of the code in a repository be measured deterministically, and what does Kataster gain from it?

## 0. Recommendation

1. **No health score.** One number hides why it is bad, and the evidence for the best-known one comes mostly from its vendor. Kataster
   shows facts: this file changes often and is large, this function got more complex in this story.
2. **Two measures, two purposes.** *Hotspots* (size × change frequency, from git) say **where** to look. The *delta* of a story (functions
   before and after) says whether it **made things worse**. An absolute state of the whole repository is neither, and never a gate.
3. **Kataster ships no parser.** Hotspots need git and line counts, so they work for every stack. Functions come from a tool the
   project already has or chooses.
4. **Measure before building** (H1). This needs no Kataster project: any repository with a
   history of bug fixes will do.

## 1. What the research says

Read on 2026-12-26. *Abstract* marks a source of which only the abstract or a search summary was read; check it before quoting it elsewhere.

| Measure | Evidence | Consequence |
|---|---|---|
| **Change history** | Beats code metrics at predicting defects over 700 projects: median AUC 95 % against 54 % [1]. Relative churn predicts defect density, absolute churn does not [2, abstract] | the base; needs only git |
| **Change coupling** (files that change together) | Tracks defects better than complexity in three Java systems [3, abstract]; worse when it crosses module boundaries [4, abstract] | fits bounded contexts exactly |
| **Size** | The strongest confounder: many class metrics lose their link to faults once size is controlled for [5, secondary] | always shown; every other measure has to beat it |
| **Cyclomatic complexity** | Only moderately linear with size at method level, strongly when summed up [6, abstract] | per function, never summed per file |
| **Cognitive complexity** | Correlates with time to understand (0.54), hardly with correctness (−0.13) [7] | a useful hint, no proof of a defect |
| **Duplication** | Contradictory: clones are mostly harmless [8, abstract], inconsistent changes to them are not [9, abstract] | not in the first version |
| **Indentation** as a language-neutral proxy | Correlates with classic complexity [10, abstract] | see the trial below: as a sum it is size again |
| **Composite score** (CodeScene Code Health) | 15 × more defects in bad files [11] – authors from the vendor, data from its customers, no size model found in the text read | not copied; proprietary anyway |

**What it means for agents.** This is the reason to care, and it is weaker than the headlines:

- After Cursor was adopted in 806 repositories, static analysis warnings rose by 30 % and complexity by 41 %, while the gain in speed was gone
  after two months [12]. Independent (Carnegie Mellon), with size as a covariate. The best argument for watching the delta.
- Agents break healthy code less often when refactoring: 15–30 % lower risk with five mid-size models, but **not significant** for
  Claude Sonnet 4.5 and Claude Code [13]. Small competition programs, two of four authors from CodeScene.
- Cleaner code costs 7–8 % fewer tokens and the pass rate does not change [14] (authors from SonarSource). In agentic reviews 3.5–6.1 % fewer per
  Code Health point, but adjusting for **file size absorbed the association** [15].
- The "40–45 % fewer tokens" in talks and articles has no study behind it that could be found.

So: expect fewer regressions in structure, not a visible drop in cost. **File size, the cheapest measure, carries much of the signal.**

**Practice.** Gates that work compare with a base instead of an absolute limit: SonarQube judges new code only, `fallow audit` pairs functions by file
and name against the merge base, big-code-analysis keys its baseline on path, qualified name and metric, without line numbers [16].

## 2. Trial in this repository

A throwaway script over 147 source files and 140 commits (git and line counts only, 0.13 s):

- **The ranking is plausible:** `src/cli.mjs`, `lib/discovery.ts`, `src/install.mjs` and `orchestrator/driver.ts` are on top.
  `lib/adopt-marathon.ts` is the largest file and only seventh, because it hardly changes.
- **Coupling finds something:** `driver.ts` and `merge.ts` changed together in 9 of 9 commits of the rarer file.
- **Indentation sum is size** (rank correlation 0.98), so it is dropped. Mean depth is less bound to size (about 0.7).
- **The forecast could not be tested here:** squash merges leave one commit after the cut that says "fix". H1 needs other repositories.

## 3. Where Kataster stands

| Exists | Gap |
|---|---|
| `rankPackages` (`lib/repo.ts`): churn per package over 500 commits | package level, used by `/adopt` only |
| `/improve-codebase-architecture`, step 1: "find the hot spots" with `git log --oneline` | the model guesses what a script can count |
| `code-reviewer`: smells as judgement calls | sees the diff; no number says that a function doubled |
| `verify.ts`: steps with `advisory`, `commands` of the project | no step compares with the base |
| `story-metrics.ts report`: cost and findings per story | does not say what a story did to the code |
| `repo-analyst`, lens history: "`git log` hotspots" | worked out anew by a model each time |

## 4. Tasks

### H1 – Does the ranking predict anything? (size S) – gate for H2 and H3

`docs/analysis/measure-code-health.mjs`, no payload. In 5 to 8 repositories with at least 1,000 commits, different languages and
recognisable fix commits: cut the history at several points, rank the files by what was known then, and count which share of later fixes
falls into the top files **that together hold 20 % of the lines**. The equal line budget keeps large files from winning by size alone.

Compared: size · commits · size × commits · relative churn · mean depth · random. Result: `docs/analysis/code-health.md`.

**Decision rule, fixed before measuring:** a ranking ships only when it finds at least 1.5 × as many fixes as *random* and beats *size* in most
repositories. When none does, H2 is reduced to coupling and H3 is dropped. When *size* alone wins, *size* ships.

Second part: coupled pairs in the same repositories, checked by hand – 10 pairs each, real dependency or noise? That sets the thresholds for H2.

### H2 – `code-health.ts` (size M)

`.claude/skills/implement/scripts/code-health.ts`, read-only; `lib/health.ts` holds the pure parts. Also `kataster health` / `gesundheit`.

```
code-health.ts                     the 10 hotspots, then pairs that change together
code-health.ts --path <prefix>     the same for one package or slice
code-health.ts --json
```

- One line per file with reasons, no score: `src/cli.mjs – 735 lines, 34 commits in 180 days`.
- **Coupling:** pairs by support and share of the rarer file's commits. Commits with more than 30 files do not count. A pair across packages or
  slices comes first and is marked: it is a hint at a wrong context boundary.
- **Deterministic:** the window ends at the date of `HEAD`, not today; ties are ordered by path; the same commit gives the same bytes. A
  shallow clone is an error message, not a wrong ranking.
- Files as in `sourceFiles`; tests apart (`isTestPath`), generated files and lock files out. Renames: follow them only if H1 shows a need.
- **No file is written.** Every call computes again, as with `q`. No author names: nobody is ranked.

### H3 – Use the hotspots (size S, after H2)

- `/improve-codebase-architecture` step 1: call the script instead of reading `git log --oneline`.
- `/adopt`: the history lens of `repo-analyst` gets the output for its slice. `rankPackages` stays.
- `story-context.ts`: one line when a file in `touches` is a hotspot, naming files it usually changes with that `touches` lacks.
  *Candidates, not the scope.*
- **No story is created from it.** Refactoring stays the user's decision.

### H4 – The delta of a story (size M, independent of H1 to H3)

`code-health.ts --base <ref>`: functions of the changed files at the merge base against `HEAD`.

- **Source:** `commands.functions` in `project.json`, a command that prints one row per function. First format: the CSV of
  [lizard](https://github.com/terryyin/lizard) (over 30 languages, needs Python; GitHub does not recognise its licence as a standard one).
  Never installed by Kataster. Without the key there is the file part only: lines before and after.
- **Pairing:** path (git's renames followed) and qualified name, never the line. Several of one name: by order. No match: new.
- **A finding** is a function that is new above the limit, or was above it and grew, or crossed it. Untouched old code is
  never one. Proposed limits: complexity 15, length 80 lines, configurable.
- Output: at most 10 lines, `src/orders/place.ts placeOrder – complexity 9 → 21`.

### H5 – Into the workflow (size S, after H4)

- `verify.ts`: an **advisory** step *code health*; it never turns the gate red.
- `code-reviewer`, criterion 7: the delta is evidence, the judgement stays the reviewer's. Default `minor`, so **no fix pass is
  started by a number**. Same text for the reviewers of `kataster staffellauf`.
- The builder does not see the limits as a target: code split to please a counter gets shallow modules, the opposite of `codebase-design`.
- Story metrics keep one record per story (functions above the limit before and after, lines), the report gets a line in *Trend*.

### H6 – Look again (size S, after 10 stories with H5)

How many findings did the reviewers confirm, how many were noise? Below half confirmed: raise the limits or remove the step. Only then is an
opt-in gate discussed (`health.gate`, only *worse than before*, off by default). Also: do stories in hotspots cost more tokens
and fix passes? That is data only Kataster has.

### H0 – What needs no code (size S, any time)

Many linters can already limit complexity per function, and `commands.lint` is already a hard gate. For a new
project that is enough and better than H4: `/bootstrap` and `engineering-conventions` propose such a rule when the stack is chosen, the
user decides the limit. H4 is for grown repositories, where an absolute limit would start with hundreds of violations.

## 5. Not planned

- **A score or a badge** – see 0; it also invites optimising the number.
- **A parser per language in the payload** – a dependency per stack; the payload has no hardcoded stack.
- **Duplication** – contradictory evidence. A project that wants it puts its tool into `commands.lint`.
- **Coverage** – useful, but it depends on the stack and needs the suite to run with it. `characterize.ts` answers the narrower question.
- **A model that judges health** – not repeatable; the code reviewer already does the judging part.

## 6. Risks

| Risk | Answer |
|---|---|
| The ranking says nothing that size does not | H1 decides that before payload is written |
| Squash merges and bulk commits blur coupling | bulk commits left out; thresholds from H1; the output names the number of commits |
| Builders split functions to satisfy a limit | advisory, reviewer judges, limit is not in the builder's prompt |
| More text in every review costs tokens | 10 lines at most, nothing printed when nothing got worse |
| A project command that changes files | the step runs like the other `commands`; the documentation says it must only read |

## 7. Order

`H1` → decision → `H2` → `H3`. `H4` → `H5` → `H6` independently. `H0` any time. One pull request each, under the rules at the top of
[issue-feedback.md](issue-feedback.md). [README.md](README.md) gets its lines once the plan is accepted.

**First: H1 and H0.** Both are small, and H1 can remove half of the plan.

## 8. Questions for the user

1. **Which question matters more:** where to refactor (H1 to H3) or whether agents make the code worse (H4 to H6)? Recommended: H1 first
   because it is cheap; the evidence for the need is stronger for H4.
2. **lizard as the first format?** Recommended: yes, as an optional tool of the project.
3. **May H1 clone public repositories** to the local machine? Recommended: yes. Your own can be added, with counts only in the result.
4. **Advisory only until H6?** Recommended: yes.

## 9. State (2026-12-26)

- **H1 done**, 8 repositories: [code-health.md](../analysis/code-health.md). By its rule *size × commits* fails; relative churn passes barely and
  makes a useless list.
- **Decided after H1:** H2 shrinks to the pairs that change together (support ≥ 5, share ≥ 0.5), no hotspot ranking. H3 is dropped, except
  for the pairs in `/improve-codebase-architecture` and `/adopt`. H4 and H5 come first.
- **H4 built** (`code-health.ts`, `lib/health.ts`). Beyond the text above: a length finding needs 5 more lines when the function was over
  the limit before; a function that moved to another changed file is not new; the limits are `health` in `project.json`.
  Tried with lizard 1.26.2 on `saleor`, `nest` and `rubocop`: 5, 2 and 1 findings over 60 commits, and a finding in 1 of 25 single
  commits of `saleor`.
- **H5 built for the reviewer only.** The code reviewer runs `code-health.ts` as evidence for criterion 7. Two parts of H5 are left out:
  - *The step in `verify.ts`* contradicts H5 itself: the builder runs `verify.ts` and would see the numbers.
  - *The record in the story metrics* is not needed for H6: the delta is deterministic, so H6 can compute it later from the merge commits
    (check one out, `--base HEAD^1`). A record would have to be written in three places (manual, `/marathon`, `kataster staffellauf`).
    The user confirmed both on 2026-12-26.
- **H2 built** with the rest of H3: `adopt/scripts/change-pairs.ts`, a script of its own because it answers another question than
  `code-health.ts`. Used by the `repo-analyst` (history lens) and `/improve-codebase-architecture`. Left out: a `kataster health` command – the two
  skills call the script. Tried on `saleor`, `nest` and `medusa`: 23, 28 and 64 pairs, about a second each.
- **H0 done:** the question is in `architect/TECH-STACK.md`, asked by `/bootstrap`; `FOUNDATION.md` builds the answer. Not in
  `engineering-conventions`: the linter's configuration is the one place for the number.
- **Next:** H6, after 10 stories with H5.

## Sources

1. Majumder, Mody, Menzies: [Revisiting Process versus Product Metrics](https://arxiv.org/abs/2008.09569), 2022. The authors note that learners were not tuned alike.
2. Nagappan, Ball: [Use of Relative Code Churn Measures](https://www.st.cs.uni-saarland.de/edu/recommendation-systems/papers/ICSE05Churn.pdf), 2005 *(abstract)*
3. D'Ambros, Lanza, Robbes: [On the Relationship Between Change Coupling and Software Defects](https://inf.usi.ch/lanza/Downloads/DAmb2009e.pdf), 2009 *(abstract)*
4. [Co-changes across architectural modules](https://seal.ics.uci.edu/publications/2015MSR.pdf), MSR 2015 *(abstract)*
5. El Emam et al., 2001, cited through [a study of complexity and Response for Class](https://arxiv.org/html/2410.06416v1) *(secondary)*. A counterpoint: [Chowdhury et al.](https://www.cs.ubc.ca/~rtholmes/papers/emse_2022_chowdhury_preprint.pdf) find that code metrics help with size controlled *(abstract)*.
6. Landman et al.: [Cyclomatic complexity and SLOC](https://homepages.cwi.nl/~jurgenv/papers/JSEP-2015.pdf), 2016 *(abstract)*
7. Muñoz Barón, Wyrich, Wagner: [Validation of Cognitive Complexity](https://arxiv.org/abs/2007.12520), 2020
8. Rahman, Bird, Devanbu: [Clones: what is that smell?](https://microsoft.com/en-us/research/wp-content/uploads/2016/02/rahman2010cws.pdf), 2010 *(abstract)*
9. Juergens et al.: [Do code clones matter?](https://portal.fis.tum.de/en/publications/do-code-clones-matter/), 2009 *(abstract)*
10. Hindle, Godfrey, Holt: [Reading Beside the Lines](https://plg.uwaterloo.ca/~migod/papers/2008/icpc08-abram.pdf), 2008 *(abstract)*
11. Tornhill, Borg: [Code Red](https://arxiv.org/abs/2203.04374), 2022
12. He et al.: [Speed at the Cost of Quality](https://arxiv.org/abs/2511.04427), MSR 2026. The introduction says 41 % more complexity; another section may say 25 %, which was not resolved.
13. Borg et al.: [Code for Machines, Not Just Humans](https://arxiv.org/abs/2601.02200), 2026
14. Trivedi, Schmitt: [Does Code Cleanliness Affect Coding Agents?](https://arxiv.org/abs/2605.20049), 2026
15. Heander, Rydenfält: [CodeHealth Predicts the Token Cost of Agentic Code Review](https://arxiv.org/abs/2610.21914), 2026. Read in part; the size adjustment is from the abstract.
16. [SonarQube: new code](https://docs.sonarsource.com/sonarqube-server/2026.1/user-guide/about-new-code) · [fallow audit](https://unpkg.com/fallow@3.50.0/skills/fallow/references/cli/audit.md) · [big-code-analysis baselines](https://dekobon.github.io/big-code-analysis/recipes/baselines.html)
