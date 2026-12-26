/**
 * PreToolUse hook (Write|Edit|MultiEdit): protects files that must not be edited by hand.
 *
 * - Generated files (BACKLOG.md, DONE.md, event-storming.md) → blocked; they are rendered by hooks and scripts.
 * - Metrics files (docs/stories/metrics/*.json) → blocked; they are append-only and written by story-metrics.ts.
 * - The marathon state (.claude/state/marathon.json and its archive) → blocked; marathon-state.ts is its only writer.
 *   The same for the run's lease and its kept worker reports (marathon-lease.json, marathon-reports/) – the scripts
 *   write them, a session that edits them could make itself the orchestrator.
 * - The same files of an adopt marathon (.claude/state/adopt-marathon*) → blocked; adopt-state.ts is their writer.
 * - The state of an orchestrator run (.claude/state/orchestrator/: run.json, log, steps, gate logs, the driver's claim) →
 *   blocked; `kataster staffellauf` is its only writer, and a session that edits it could make a blocked story look done.
 *   Judged by the absolute path: a builder works in a worktree, and the run's directory is in the main checkout.
 * - The result of the last verify run (.claude/state/last-verify.json) → blocked; verify.ts is its only writer, and a hand
 *   edit would fake a green gate.
 * - The question store of an adopt marathon (docs/domain/adoption/questions-*.json) → blocked; adopt-questions.ts
 *   writes it, and answers are typed into the document next to it.
 * - Accepted ADRs are not edited, only superseded. Two changes are allowed:
 *   - `status: accepted` → `status: superseded by ADR-NNNN`, nothing else,
 *   - an editorial change (typo, outdated path, formatting) that keeps `status: accepted`, keeps every earlier entry
 *     of the `## Editorial changes` section and adds at least one entry `- YYYY-MM-DD: <what changed>` to it. The
 *     decision itself never changes this way; a changed decision is a new ADR. The heading of the section is also
 *     `adr.editorialHeading` of `.claude/project.json` when that is set; the English one always stays valid.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { DEFAULT_EDITORIAL_HEADING, editorialHeading } from "../lib/config.ts";
import { rel, ROOT } from "../lib/discovery.ts";

const GENERATED = new Set(["docs/stories/BACKLOG.md", "docs/stories/DONE.md", "docs/domain/event-storming.md"]);

let data: Record<string, any>;
try {
  data = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}
const ti = data.tool_input ?? {};
const fp: unknown = ti.file_path;
if (typeof fp !== "string" || !fp) process.exit(0);
const path = isAbsolute(fp) ? fp : join(data.cwd || ROOT, fp);
const r = rel(path);

/**
 * The dated entries of the log sections, in the order of the file: every `##` section whose heading is the default one
 * or the configured one (trimmed, without case; plain string comparison, never a pattern built from the value).
 */
function editorialEntries(text: string): string[] {
  const names = new Set([DEFAULT_EDITORIAL_HEADING, editorialHeading()].map((name) => name.toLowerCase()));
  const out: string[] = [];
  let inLog = false;
  for (const line of text.replaceAll("\r\n", "\n").split("\n")) {
    const heading = /^(#{1,2})\s+(.*?)\s*$/.exec(line);
    if (heading) {
      inLog = heading[1] === "##" && names.has(heading[2].toLowerCase());
      continue;
    }
    if (inLog && /^\s*[-*]\s+\d{4}-\d{2}-\d{2}\s*[:–-]\s*\S/.test(line)) out.push(line.trim());
  }
  return out;
}

/** An editorial change keeps the ADR accepted, keeps the log and adds at least one entry to it. */
function isEditorialChange(old: string, next: string, newStatus: string): boolean {
  if (newStatus !== "accepted") return false;
  const before = editorialEntries(old);
  const after = editorialEntries(next);
  return after.length > before.length && before.every((entry) => after.includes(entry));
}

function block(msg: string): never {
  process.stderr.write(`Blocked: ${msg}\n`);
  process.exit(2);
}

if (GENERATED.has(r)) block(`'${r}' is generated – change its sources (story files, events.yaml) instead.`);
if (/^docs\/stories\/metrics\/[^/]+\.json$/.test(r)) {
  block(`'${r}' is an append-only metrics file – it is written by \`story-metrics.ts mark … end\` and \`collect\`, never by hand.`);
}

if (/^\.claude\/state\/marathon(?:\.json|\/[^/]+\.json|-lease\.json|-reports\/[^/]+\.json)$/.test(r)) {
  block(`'${r}' is the state of a marathon run – it changes only through \`node .claude/skills/marathon/scripts/marathon-state.ts\` (locked, atomic, validated).`);
}

if (r.startsWith(".claude/state/adopt-marathon")) {
  block(`'${r}' is the state of an adopt marathon – it changes only through \`node .claude/skills/adopt/scripts/adopt-state.ts\` (locked, atomic, validated).`);
}
if (resolve(path).replaceAll("\\", "/").includes("/.claude/state/orchestrator/")) {
  block(`'${r}' is the state of an orchestrator run – only \`kataster staffellauf\` writes it (locked, atomic, validated).`);
}
if (r === ".claude/state/last-verify.json") {
  block(`'${r}' is the result of the last verify run – only \`node .claude/skills/implement/scripts/verify.ts\` writes it; a hand edit would fake a green gate.`);
}
if (/^docs\/domain\/adoption\/questions-[^/]+\.json$/.test(r)) {
  block(`'${r}' is the question store of an adopt marathon – only \`adopt-questions.ts\` writes it; answers go into the .md next to it.`);
}

// OpenCode's `patch` gives the path only: what it does to an ADR cannot be judged here.
if (data.tool_name !== "Patch" && /^docs\/adr\/(?:superseded\/)?\d{4}-.*\.md$/.test(r) && existsSync(path)) {
  const old = readFileSync(path, "utf8");
  if (!/^status:\s*accepted\s*$/m.test(old)) process.exit(0);

  let next: string;
  if (data.tool_name === "Write") {
    next = String(ti.content ?? "");
  } else {
    const edits: { old_string: string; new_string: string; replace_all?: boolean }[] =
      data.tool_name === "MultiEdit" ? ti.edits ?? [] : [ti];
    next = old;
    for (const e of edits) next = e.replace_all ? next.split(e.old_string).join(e.new_string) : next.replace(e.old_string, e.new_string);
  }
  const withoutStatus = (t: string) => t.replace(/^status:.*$/m, "");
  const newStatus = /^status:\s*(.*?)\s*$/m.exec(next)?.[1] ?? "";
  const superseded = withoutStatus(next) === withoutStatus(old) && /^superseded by ADR-\d{4}$/.test(newStatus);
  if (!superseded && !isEditorialChange(old, next, newStatus)) {
    block(
      `'${r}' is an accepted ADR. A changed decision is a new ADR (status: proposed); once the user accepts it, ` +
        "only change this one's status to 'superseded by ADR-NNNN'. An editorial change (typo, outdated path, " +
        "formatting) keeps 'status: accepted' and adds a line '- YYYY-MM-DD: <what changed>' under " +
        `'## ${editorialHeading()}'.`,
    );
  }
}
process.exit(0);
