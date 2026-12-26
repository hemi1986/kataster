#!/usr/bin/env node
/**
 * Measurement for docs/analysis/code-health.md (task H1 of docs/plans/code-health.md): does a ranking of files, built from
 * what a repository knew at a point in time, find the files that needed fixes in the 12 months after it? Usage:
 *
 *   node measure-code-health.mjs [--json <file>] [--pairs <n>] <clone> [<clone> …]
 *
 * Reads the clones through git only: no checkout, nothing in them is run or written. A shallow clone is refused.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { isTestPath } from "../../.claude/lib/glob.ts";

const argv = process.argv.slice(2);
const option = (name) => {
  const i = argv.indexOf(name);
  return i < 0 ? null : argv.splice(i, 2)[1];
};
const jsonFile = option("--json");
const showPairs = Number(option("--pairs") ?? 0);
if (!argv.length) {
  console.error("Usage: node measure-code-health.mjs [--json <file>] [--pairs <n>] <clone>…");
  process.exit(2);
}

const DAY = 86_400;
const MONTHS_BACK = [12, 24, 36, 48];
const HORIZON = 365;
const WINDOWS = { 180: 180, 365: 365, all: 100_000 };
const BUDGET = 0.2;
const BULK = 30;
const MIN_HITS = 20;
const SHUFFLES = 200;
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|java|rb|rs|kt|cs|php|swift|scala)$/;
const NOT_OURS = /(^|\/)(node_modules|vendor|dist|build|docs?|examples?|samples?|benchmarks?|benches|fixtures|integration([-_]tests?)?|migrations|generated|www)\/|\.min\.|\.d\.ts$|\.pb\.go$|[._]generated\.|(^|\/)conftest\.py$/i;
const FIX = /\b(fix(es|ed|ing)?|bug(fix)?|hotfix)\b/i;
const NO_FIX = /\b(typos?|docs?|documentation|readme|comments?|changelog|lint(er|ing)?|format(ting)?|style|tests?|specs?|flaky|ci|deps|dependency|dependencies|translations?|i18n|example|examples|build)\b/i;
const isSource = (p) => SOURCE.test(p) && !NOT_OURS.test(p) && !isTestPath(p);

const RANKERS = {
  size: (f) => f.loc,
  commits: (f) => f.commits,
  "size × commits": (f) => f.loc * f.commits,
  "relative churn": (f) => f.churned / f.loc,
  "mean depth": (f) => f.depth,
  "commits ÷ size *": (f) => f.commits / f.loc,
};

function gitIn(dir) {
  return (args, input) =>
    execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: dir, input, maxBuffer: 2 ** 31 - 1, stdio: ["pipe", "pipe", "ignore"] });
}

function commitsOf(git, range, since) {
  const args = ["log", "--no-merges", "--no-renames", "--numstat", "--format=%x01%H%x02%ct%x02%s", ...range];
  const out = [];
  for (const block of git(args).toString("utf8").split("\x01").slice(1)) {
    const [head, ...lines] = block.split("\n");
    const [hash, at, subject] = head.split("\x02");
    if (since !== undefined && Number(at) < since) continue;
    const files = [];
    for (const line of lines) {
      const [added, deleted, path] = line.split("\t");
      if (path && isSource(path)) files.push({ path, churned: (Number(added) || 0) + (Number(deleted) || 0) });
    }
    out.push({ hash, at: Number(at), subject, files });
  }
  return out;
}

function filesAt(git, commit) {
  const entries = git(["ls-tree", "-r", "-z", commit]).toString("utf8").split("\0").filter(Boolean)
    .map((e) => /^(\d+) blob (\w+)\t(.+)$/s.exec(e))
    .filter((m) => m && m[1] !== "120000" && isSource(m[3]))
    .map((m) => ({ sha: m[2], path: m[3] }));
  const raw = git(["cat-file", "--batch"], entries.map((e) => e.sha).join("\n") + "\n");
  let pos = 0;
  const files = new Map();
  for (const { path } of entries) {
    const eol = raw.indexOf(10, pos);
    const size = Number(raw.toString("utf8", pos, eol).split(" ")[2]);
    const lines = raw.toString("utf8", eol + 1, eol + 1 + size).split("\n").filter((l) => l.trim());
    pos = eol + 1 + size + 1;
    if (!lines.length) continue;
    const width = lines.map((l) => /^[ \t]*/.exec(l)[0].replace(/\t/g, "    ").length);
    const unit = [2, 4].map((u) => [u, width.filter((w) => w === u).length]).sort((a, b) => b[1] - a[1])[0][0];
    files.set(path, { path, loc: lines.length, depth: width.reduce((a, b) => a + b, 0) / unit / lines.length, commits: 0, churned: 0 });
  }
  return files;
}

/** Share of the fixes in the first files that hold `BUDGET` of the lines; the file on the border counts in part. */
function found(files, hits, total) {
  let left = files.reduce((sum, f) => sum + f.loc, 0) * BUDGET;
  let sum = 0;
  for (const f of files) {
    const part = Math.min(1, left / f.loc);
    sum += (hits.get(f.path) ?? 0) * part;
    left -= f.loc * part;
    if (left <= 0) break;
  }
  return sum / total;
}

function seeded(seed) {
  let s = seed;
  return () => ((s = (s * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
}

function shuffled(files, next) {
  const out = [...files];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const by = (score) => (a, b) => score(b) - score(a) || (a.path < b.path ? -1 : 1);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function pairsOf(commits, files) {
  const count = new Map();
  const pairs = new Map();
  for (const c of commits) {
    const paths = c.files.map((f) => f.path).filter((p) => files.has(p)).sort();
    if (paths.length > BULK) continue;
    for (const p of paths) count.set(p, (count.get(p) ?? 0) + 1);
    for (let i = 0; i < paths.length; i++)
      for (let j = i + 1; j < paths.length; j++) {
        const key = `${paths[i]}\n${paths[j]}`;
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
      }
  }
  return [...pairs].map(([key, support]) => {
    const [a, b] = key.split("\n");
    return { a, b, support, degree: support / Math.min(count.get(a), count.get(b)), rarer: count.get(a) <= count.get(b) ? a : b };
  });
}

/** How often the partner changed too when the rarer file of a pair changed in the year after – null without such a change. */
function kept(pair, future) {
  let changed = 0;
  let together = 0;
  const other = pair.rarer === pair.a ? pair.b : pair.a;
  for (const c of future) {
    if (c.files.length > BULK) continue;
    const paths = new Set(c.files.map((f) => f.path));
    if (!paths.has(pair.rarer)) continue;
    changed++;
    if (paths.has(other)) together++;
  }
  return changed ? together / changed : null;
}

const SUPPORT = [3, 5, 8];
const DEGREE = [0.3, 0.5, 0.7];
const report = [];

for (const dir of argv) {
  const git = gitIn(dir);
  const text = (...args) => git(args).toString("utf8").trim();
  if (text("rev-parse", "--is-shallow-repository") === "true") {
    console.error(`${dir}: shallow clone – the history is needed`);
    process.exit(1);
  }
  const headAt = Number(text("log", "-1", "--format=%ct"));
  const repo = { name: basename(dir), head: text("rev-parse", "--short", "HEAD"), commits: Number(text("rev-list", "--count", "HEAD")), cuts: [], pairs: {} };
  const kepts = {};
  for (const months of MONTHS_BACK) {
    const cutAt = headAt - Math.round(months * 30.4375 * DAY);
    const at = (ts) => text("rev-list", "-1", "--first-parent", `--before=${ts}`, "HEAD");
    const cut = at(cutAt);
    const end = at(cutAt + HORIZON * DAY);
    if (!cut || !end) continue;
    const files = filesAt(git, cut);
    const past = commitsOf(git, [cut]);
    const future = commitsOf(git, [`${cut}..${end}`]);
    const fixes = future.filter((c) => FIX.test(c.subject) && !NO_FIX.test(c.subject) && c.files.length > 0 && c.files.length <= BULK);
    const hits = new Map();
    let lost = 0;
    for (const c of fixes)
      for (const { path } of c.files) {
        if (files.has(path)) hits.set(path, (hits.get(path) ?? 0) + 1);
        else lost++;
      }
    const total = [...hits.values()].reduce((a, b) => a + b, 0);
    if (total < MIN_HITS) {
      repo.cuts.push({ months, skipped: `${total} fixes` });
      continue;
    }
    const next = seeded(42);
    const all = [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    const random = mean(Array.from({ length: SHUFFLES }, () => found(shuffled(all, next), hits, total)));
    const result = { months, files: files.size, fixCommits: fixes.length, hits: total, lost, random, windows: {}, first10: {}, first10Any: hits.size / files.size };
    for (const [window, days] of Object.entries(WINDOWS)) {
      for (const f of all) Object.assign(f, { commits: 0, churned: 0 });
      for (const c of past) {
        if (c.at < cutAt - days * DAY || c.files.length > BULK) continue;
        for (const { path, churned } of c.files) {
          const f = files.get(path);
          if (f) Object.assign(f, { commits: f.commits + 1, churned: f.churned + churned });
        }
      }
      result.first10[window] = Object.fromEntries(Object.entries(RANKERS).map(([name, score]) => {
        const first = [...all].sort(by(score)).slice(0, 10);
        return [name, { fixed: first.filter((f) => hits.has(f.path)).length / 10, loc: mean(first.map((f) => f.loc)) }];
      }));
      result.windows[window] = Object.fromEntries(Object.entries(RANKERS).map(([name, score]) => [name, found([...all].sort(by(score)), hits, total)]));
    }
    repo.cuts.push(result);

    for (const pair of pairsOf(past.filter((c) => c.at >= cutAt - 365 * DAY), files)) {
      if (pair.support < SUPPORT[0] || pair.degree < DEGREE[0]) continue;
      const k = kept(pair, future);
      for (const s of SUPPORT)
        for (const g of DEGREE)
          if (pair.support >= s && pair.degree >= g) {
            const cell = (kepts[`${s}/${g}`] ??= { pairs: 0, values: [] });
            cell.pairs++;
            if (k !== null) cell.values.push(k);
          }
    }
  }
  for (const [key, cell] of Object.entries(kepts)) repo.pairs[key] = { pairs: cell.pairs, judged: cell.values.length, kept: mean(cell.values) };

  if (showPairs) {
    const files = filesAt(git, "HEAD");
    repo.sample = pairsOf(commitsOf(git, ["HEAD"], headAt - 365 * DAY), files)
      .filter((p) => p.support >= 5 && p.degree >= 0.5)
      .sort((x, y) => y.support * y.degree - x.support * x.degree || (x.a + x.b < y.a + y.b ? -1 : 1))
      .slice(0, showPairs)
      .map(({ a, b, support, degree }) => ({ a, b, support, degree: Number(degree.toFixed(2)) }));
  }
  report.push(repo);
}

const pct = (x) => (Number.isFinite(x) ? String(Math.round(x * 100)) : "–").padStart(4);
const names = Object.keys(RANKERS);
const measured = (repo) => repo.cuts.filter((c) => !c.skipped);
const value = (repo, window, name) => mean(measured(repo).map((c) => c.windows[window][name]));
const chance = (repo) => mean(measured(repo).map((c) => c.random));

console.log("## Repositories\n\n| Repository | Head | Commits | Cuts | Files | Fix commits | Fixed files | On files not there at the cut |\n|---|---|---|---|---|---|---|---|");
for (const r of report) {
  const cuts = measured(r);
  const sum = (key) => cuts.reduce((a, c) => a + c[key], 0);
  console.log(`| ${r.name} | \`${r.head}\` | ${r.commits} | ${cuts.length} | ${Math.round(mean(cuts.map((c) => c.files)))} | ${sum("fixCommits")} | ${sum("hits")} | ${sum("lost")} |`);
}
for (const window of Object.keys(WINDOWS)) {
  console.log(`\n## Window ${window}: % of the fixes in the first files with 20 % of the lines\n\n| Repository | random | ${names.join(" | ")} |\n|---|---|${names.map(() => "---").join("|")}|`);
  for (const r of report) console.log(`| ${r.name} | ${pct(chance(r))} | ${names.map((n) => pct(value(r, window, n))).join(" | ")} |`);
  const usable = report.filter((r) => measured(r).length);
  console.log(`| **mean** | ${pct(mean(usable.map(chance)))} | ${names.map((n) => pct(mean(usable.map((r) => value(r, window, n))))).join(" | ")} |`);
  console.log(`| ≥ 1.5 × random | | ${names.map((n) => `${usable.filter((r) => value(r, window, n) >= 1.5 * chance(r)).length}/${usable.length}`).join(" | ")} |`);
  console.log(`| better than size | | ${names.map((n) => (n === "size" ? "–" : `${usable.filter((r) => value(r, window, n) > value(r, window, "size")).length}/${usable.length}`)).join(" | ")} |`);
}
for (const window of Object.keys(WINDOWS)) {
  console.log(`\n## Window ${window}: % of the first 10 files that got a fix (mean lines per file)\n\n| Repository | any file | ${names.join(" | ")} |\n|---|---|${names.map(() => "---").join("|")}|`);
  const usable = report.filter((r) => measured(r).length);
  const cell = (r, name, key) => mean(measured(r).map((c) => c.first10[window][name][key]));
  for (const r of usable) console.log(`| ${r.name} | ${pct(mean(measured(r).map((c) => c.first10Any)))} | ${names.map((n) => `${pct(cell(r, n, "fixed")).trim()} (${Math.round(cell(r, n, "loc"))})`).join(" | ")} |`);
  console.log(`| **mean** | ${pct(mean(usable.map((r) => mean(measured(r).map((c) => c.first10Any)))))} | ${names.map((n) => `${pct(mean(usable.map((r) => cell(r, n, "fixed")))).trim()} (${Math.round(mean(usable.map((r) => cell(r, n, "loc"))))})`).join(" | ")} |`);
}
console.log("\n## Pairs: number of pairs, and how often the partner changed too in the year after (%)\n");
const cells = SUPPORT.flatMap((s) => DEGREE.map((g) => `${s}/${g}`));
console.log(`| Repository | ${cells.join(" | ")} |\n|---|${cells.map(() => "---").join("|")}|`);
for (const r of report) console.log(`| ${r.name} | ${cells.map((k) => (r.pairs[k] ? `${r.pairs[k].pairs}: ${pct(r.pairs[k].kept).trim()}` : "0")).join(" | ")} |`);
for (const r of report.filter((x) => x.sample)) {
  console.log(`\n### ${r.name}`);
  for (const p of r.sample) console.log(`${p.support} (${p.degree})  ${p.a}  |  ${p.b}`);
}
if (jsonFile) writeFileSync(jsonFile, JSON.stringify(report, null, 2) + "\n");
