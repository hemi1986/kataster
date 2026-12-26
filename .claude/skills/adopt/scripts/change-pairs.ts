/**
 * Source files that change together in the git history – dependencies that imports do not show.
 *
 *   node .claude/skills/adopt/scripts/change-pairs.ts
 *   node .claude/skills/adopt/scripts/change-pairs.ts --paths "packages/orders,src/api/order*"
 *   node .claude/skills/adopt/scripts/change-pairs.ts --json
 *
 * Exit 0 with or without pairs, 1 when the history cannot be read, 2 for a wrong call. Read-only.
 */
import { parseArgs } from "../../../lib/args.ts";
import * as c from "../../../lib/change-pairs.ts";
import { ROOT } from "../../../lib/config.ts";
import { gitRaw } from "../../../lib/git.ts";
import { isHealthSource } from "../../../lib/health.ts";
import { readRepoMap } from "../../../lib/repo.ts";

const MAX_LINES = 10;
const DAY = 86_400;

const args = parseArgs({
  usage: [
    "Usage: node .claude/skills/adopt/scripts/change-pairs.ts [--paths <list>] [--json]",
    "",
    "  --paths <list>  only pairs with a file in these directories or globs, comma-separated",
    "  --json          every pair, machine-readable",
  ].join("\n"),
  flags: ["--json"],
  values: ["--paths"],
});

function fail(message: string): never {
  console.error(`change-pairs: ${message}`);
  process.exit(1);
}

const head = gitRaw(ROOT, ["log", "-1", "--format=%h %ct"])?.trim().split(" ");
if (!head || head.length !== 2) fail("no git history here");
if (gitRaw(ROOT, ["rev-parse", "--is-shallow-repository"])?.trim() === "true") fail("shallow clone – fetch the history first (git fetch --unshallow)");

const since = Number(head[1]) - c.PAIR_WINDOW_DAYS * DAY;
const tree = gitRaw(ROOT, ["ls-tree", "-r", "--name-only", "-z", "HEAD"]);
const log = gitRaw(ROOT, ["log", "--no-merges", "--no-renames", "--relative", "--name-only", "-z", `--since=${since}`, "--format=%x01"]);
if (tree === null || log === null) fail("git could not read the history");

const present = new Set(tree.split("\0"));
const commits = log
  .split("\x01")
  .slice(1)
  .map((block) => block.split(/[\0\n]/).filter((path) => path && isHealthSource(path)))
  .filter((files) => files.length > 0);
const scope = (args.values.get("--paths") ?? "").split(",").map((p) => p.trim().replace(/^\.\//, "")).filter(Boolean);
const packages = (readRepoMap(ROOT)?.packages ?? []).map((p) => p.path);
const pairs = c
  .changePairs(commits, packages)
  .filter((p) => present.has(p.rarer) && present.has(p.other))
  .filter((p) => !scope.length || c.inScope(p.rarer, scope) || c.inScope(p.other, scope));

if (args.flags.has("--json")) {
  console.log(JSON.stringify({ head: head[0], days: c.PAIR_WINDOW_DAYS, commits: commits.length, pairs }, null, 2));
  process.exit(0);
}

console.log(`Files that change together: ${pairs.length} pair(s) · ${commits.length} commits with source files in the ${c.PAIR_WINDOW_DAYS} days before ${head[0]}`);
for (const pair of pairs.slice(0, MAX_LINES)) console.log(c.describePair(pair));
if (pairs.length > MAX_LINES) console.log(`… ${pairs.length - MAX_LINES} more (--paths narrows, --json lists all)`);
