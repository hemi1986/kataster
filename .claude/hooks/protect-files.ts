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
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { rel, ROOT } from "../lib/discovery.ts";

const GENERATED = new Set(["docs/stories/BACKLOG.md", "docs/stories/DONE.md", "docs/domain/event-storming.md"]);

let data: Record<string, any>;
try {
  data = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}
const fp: unknown = data.tool_input?.file_path;
if (typeof fp !== "string" || !fp) process.exit(0);
const path = isAbsolute(fp) ? fp : join(data.cwd || ROOT, fp);
const r = rel(path);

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
process.exit(0);
