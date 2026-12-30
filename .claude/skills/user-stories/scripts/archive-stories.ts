/**
 * Moves the finished stories (`done`, `superseded`) to docs/stories/done/ and an open one that lies there back, rewrites the
 * relative links in the Markdown files below docs/ and renders BACKLOG.md and DONE.md. Commits nothing: it prints the commands.
 *
 * Usage: node .claude/skills/user-stories/scripts/archive-stories.ts [--write]     (without --write it only lists)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as a from "../../../lib/adopt-marathon.ts";
import { parseArgs } from "../../../lib/args.ts";
import { loadBacklogConfig } from "../../../lib/config.ts";
import * as d from "../../../lib/discovery.ts";
import * as e from "../../../lib/engineering.ts";
import { changedPaths, gitRaw } from "../../../lib/git.ts";
import { runningOrchestratorRun } from "../../../lib/lease.ts";
import { mentionsMoved, relink } from "../../../lib/story-links.ts";
import { ARCHIVE_PATH, isArchivePath, isStoryPath, STORIES_PATH, twinPath } from "../../../lib/story-path.ts";

const { flags } = parseArgs({
  usage:
    "Usage: node .claude/skills/user-stories/scripts/archive-stories.ts [--write]\n" +
    `  Moves done and superseded stories to ${ARCHIVE_PATH}/ (and an open one back). Without --write it only lists.`,
  flags: ["--write"],
});
const write = flags.has("--write");
const GENERATED = [`${STORIES_PATH}/BACKLOG.md`, `${STORIES_PATH}/DONE.md`];

const listed = (paths: string[], max = 10): string => `${paths.slice(0, max).join(", ")}${paths.length > max ? `, … (${paths.length} in all)` : ""}`;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const quoted = (path: string): string => (/^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);

/** Every Markdown file below docs/, without links to elsewhere and what a tool keeps there. */
function markdownFiles(dir: string): string[] {
  if (!existsSync(join(d.ROOT, dir))) return [];
  return readdirSync(join(d.ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name.startsWith(".") || entry.name === "node_modules" ? [] : markdownFiles(path);
    return entry.isFile() && entry.name.endsWith(".md") && !GENERATED.includes(path) ? [path] : [];
  });
}

/** Why nothing may be moved now. */
function refusals(moves: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  if (process.env.KATASTER_ORCHESTRATED === "1") out.push("this is a step of `kataster staffellauf` – a builder moves no stories");
  const orchestrated = runningOrchestratorRun();
  if (orchestrated) out.push(`the run ${orchestrated} of \`kataster staffellauf\` is running – end it first`);
  try {
    const marathon = e.readMarathonState();
    if (marathon?.status === "running") out.push(`the marathon ${marathon.run} is running – end it first`);
    const adopt = a.readAdoptState();
    if (adopt && adopt.status !== "finished") out.push(`the adopt run ${adopt.run} is ${adopt.status} – finish it first`);
  } catch (error) {
    out.push(error instanceof Error ? error.message : String(error));
  }
  const taken = [...moves.values()].filter((path) => existsSync(join(d.ROOT, path)));
  if (taken.length) out.push(`there is a file already: ${listed(taken)}`);
  const open = changedPaths(d.ROOT).filter(isStoryPath);
  if (open.length) out.push(`uncommitted story changes: ${listed(open)} – commit them first, a move and an edit in one commit hide each other`);
  return out;
}

const { parsed, failures } = d.loadStories();
const moves = new Map<string, string>();
for (const s of parsed) {
  const path = d.rel(s.path);
  if (!isStoryPath(path) || !(d.STATUSES as readonly unknown[]).includes(s.meta.status)) continue;
  if (d.FINISHED_STATUSES.has(s.meta.status) !== isArchivePath(path)) moves.set(path, twinPath(path));
}
for (const [path, reason] of failures) console.log(`SKIPPED  ${d.rel(path)}: ${reason}`);
if (!moves.size) {
  console.log("Nothing to move.");
  process.exit(0);
}

const refused = refusals(moves);
if (write && refused.length) {
  console.error(`Nothing was moved:\n${refused.map((r) => `  - ${r}`).join("\n")}`);
  process.exit(1);
}

const changed = new Map<string, string>();
const unresolved: string[] = [];
const mentions: string[] = [];
let links = 0;
for (const from of markdownFiles("docs")) {
  const text = readFileSync(join(d.ROOT, from), "utf8");
  const result = relink(text, { from, to: moves.get(from) ?? from, moves, exists: (path) => existsSync(join(d.ROOT, path)) });
  if (result.count) changed.set(from, result.text);
  links += result.count;
  for (const target of result.unresolved) unresolved.push(`${from}: ${target}`);
  if (mentionsMoved(result.text, moves)) mentions.push(from);
}

for (const [from, to] of moves) console.log(`${write ? "MOVED" : "MOVE"}  ${from} → ${to}`);
if (write) {
  for (const [path, text] of changed) writeFileSync(join(d.ROOT, path), text, "utf8");
  for (const [from, to] of moves) {
    mkdirSync(dirname(join(d.ROOT, to)), { recursive: true });
    renameSync(join(d.ROOT, from), join(d.ROOT, to));
  }
  d.writeBacklogMd();
}

console.log(`\n${plural(moves.size, "story", "stories")}, ${plural(links, "link", "links")} in ${plural(changed.size, "file", "files")}${write ? "" : " – nothing written, --write does it"}.`);
if (unresolved.length) console.log(`Links that lead nowhere, left alone:\n${unresolved.map((u) => `  ${u}`).join("\n")}`);
if (mentions.length) console.log(`Files that name an old path outside a link, left alone: ${listed(mentions)}`);
console.log("Files outside docs/ were not looked at.");

if (loadBacklogConfig().provider !== "local") {
  const rewritten = new Set(changed.keys());
  const due = parsed.filter((s) => rewritten.has(d.rel(s.path)) && s.meta.external).map(d.storyId).sort();
  if (due.length) console.log(`A rewritten link changes the text the tracker has – push after the commit: /backlog push ${due.join(" ")}`);
}

if (!write) {
  if (refused.length) console.log(`--write would refuse now:\n${refused.map((r) => `  - ${r}`).join("\n")}`);
} else if (gitRaw(d.ROOT, ["rev-parse", "--git-dir"]) !== null) {
  const ids = [...new Set([...moves.keys()].map((path) => path.split("/").pop()!.split("-")[0]))];
  const others = [...changed.keys()].filter((path) => !moves.has(path) && !isStoryPath(path));
  const ignored = new Set((others.length ? gitRaw(d.ROOT, ["check-ignore", "-z", "--", ...others]) ?? "" : "").split("\0"));
  const paths = [...ids.map((prefix) => `'${STORIES_PATH}/${prefix}-*.md'`), ARCHIVE_PATH, ...GENERATED, ...others.filter((path) => !ignored.has(path)).map(quoted)];
  console.log(`\nCommit the move by itself, so that \`git log --follow\` keeps working:\n  git add -A -- ${paths.join(" ")}\n  git commit -m "Move finished stories to ${ARCHIVE_PATH}/"`);
}
