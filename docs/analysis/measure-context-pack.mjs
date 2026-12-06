#!/usr/bin/env node
/**
 * Measurement for docs/analysis/kontext-ansatz-b1.md: builds the context pack of some stories in a copy of a
 * project and counts words per section. Usage:
 *
 *   node measure-context-pack.mjs <project-copy> ST-100 ST-110 …
 *
 * The copy needs `.claude/` (the payload to measure, with its node_modules) and the project's docs. The script only
 * reads `<project-copy>` and never writes to it. Words are whitespace-separated tokens, as in kontext-phase-a.md.
 */
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const [dir, ...ids] = process.argv.slice(2);
if (!dir || !ids.length) {
  console.error("Usage: node measure-context-pack.mjs <project-copy> ST-NNN…");
  process.exit(1);
}
// H2 headings of the pack; any other `## ` line is part of an ADR's full text and counts for the section before it.
const PACK_SECTIONS = /^(Branch|Story file|Test titles|Acceptance checklist|Dependencies|Research sources|Event storming model|Glossary|Context maps|Data model|ADRs|Open questions about this story)\b/;
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const script = join(resolve(dir), ".claude", "skills", "implement", "scripts", "story-context.ts");
const rows = [];
for (const id of ids) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [script, id], { cwd: resolve(dir), encoding: "utf8", maxBuffer: 1 << 28 });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (r.status !== 0) {
    rows.push({ id, error: `exit ${r.status}: ${r.stderr.trim().split("\n").pop()}` });
    continue;
  }
  const sections = new Map();
  let current = "(head)";
  let fenced = false;
  for (const line of r.stdout.split("\n")) {
    if (/^`{3,}/.test(line)) fenced = !fenced;
    const h = !fenced && /^## (.+)$/.exec(line);
    if (h && PACK_SECTIONS.test(h[1])) current = h[1].replace(/\s*\(.*$/, "").trim();
    sections.set(current, (sections.get(current) ?? 0) + words(line));
  }
  // Hotspots are part of the model section; count the lines of hotspot items separately.
  const hs = [...r.stdout.matchAll(/- id: (HS-[\w-]+)[\s\S]*?(?=\n- id: |\n```)/g)].reduce((n, m) => n + words(m[0]), 0);
  rows.push({ id, total: words(r.stdout), chars: r.stdout.length, ms: Math.round(ms), hotspotYaml: hs, sections: Object.fromEntries(sections) });
}
console.log(JSON.stringify(rows, null, 2));
