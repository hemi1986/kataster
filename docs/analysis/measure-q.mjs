#!/usr/bin/env node
/**
 * Measurement for docs/analysis/kontext-ansatz-b4.md: what the `q` answers cost against reading the files they
 * replace, in a copy of a project. Usage:
 *
 *   node measure-q.mjs <project-copy> "<find words>" ["<find words>" …]
 *
 * The copy needs `.claude/` (the payload to measure, with its node_modules) and the project's docs. The script only
 * reads `<project-copy>` and never writes to it. Words are whitespace-separated tokens (the convention of
 * kontext-phase-a.md); characters / 4 is the second estimate, because IDs and file names cost more tokens per word.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [dir, ...ideas] = process.argv.slice(2);
if (!dir || !ideas.length) {
  console.error('Usage: node measure-q.mjs <project-copy> "<find words>"…');
  process.exit(1);
}
const root = resolve(dir);
const script = join(root, ".claude", "skills", "domain-model", "scripts", "q.ts");
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), "utf8") : "");
const q = (...args) => {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  return { out: r.stdout, status: r.status, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
};
const size = (text) => ({ words: words(text), tokens: Math.round(words(text) * 1.4), tokens4: Math.round(text.length / 4) });
const fmt = (s) => `${String(s.words).padStart(7)} words  ~${String(s.tokens).padStart(6)} tokens (w×1.4)  ~${String(s.tokens4).padStart(6)} (chars/4)`;

const adrFiles = existsSync(join(root, "docs", "adr")) ? readdirSync(join(root, "docs", "adr")).filter((f) => /^\d{4}-.*\.md$/.test(f)) : [];
const feature = (name, text) => ({ name, text });

console.log(`Project copy: ${root}\n`);
console.log("## /feature and /shape step 1: the files the skill used to name, read whole, against the vision + CONTEXT + feature pack\n");
const common = ["docs/product/vision.md", "CONTEXT.md"];
const before = [
  ...common,
  "docs/domain/events.yaml",
  "docs/domain/context-map.md",
  "docs/domain/context-map.as-is.md",
  "docs/domain/gap-register.md",
  "docs/architecture/data-model.md",
  "docs/stories/BACKLOG.md",
  ...adrFiles.map((f) => `docs/adr/${f}`),
];
const beforeText = before.map(read).join("\n");
console.log(`before (every file named in step 1, whole):${fmt(size(beforeText))}`);
for (const f of before.filter((x) => !x.startsWith("docs/adr/"))) console.log(`    ${f.padEnd(40)}${fmt(size(read(f)))}`);
console.log(`    ${`docs/adr/ (${adrFiles.length} files)`.padEnd(40)}${fmt(size(adrFiles.map((f) => read(`docs/adr/${f}`)).join("\n")))}`);
console.log("");
for (const idea of ideas) {
  const pack = q("feature-pack", "--find", idea);
  const after = common.map(read).join("\n") + "\n" + pack.out;
  const saved = size(beforeText).words - size(after).words;
  console.log(`after, find "${idea}" (exit ${pack.status}, ${pack.ms.toFixed(0)} ms): vision + CONTEXT + pack${fmt(size(after))}   saves ${saved} words (${Math.round((saved / size(beforeText).words) * 100)} %)`);
  console.log(`    the pack alone:${fmt(size(pack.out))}`);
  const contexts = [...pack.out.matchAll(/^## (BC-[A-Za-z0-9]+) –/gm)].map((m) => m[1]);
  console.log(`    contexts: ${contexts.join(", ") || "none"}`);
}

console.log("\n## Single questions against the file they replace\n");
const row = (label, question, replaced) => {
  const a = q(...question);
  const b = size(replaced);
  const n = size(a.out);
  console.log(`${label.padEnd(34)} q: ${String(n.words).padStart(6)} words   file: ${String(b.words).padStart(6)} words   (${a.status === 0 ? `${Math.round((1 - n.words / Math.max(1, b.words)) * 100)} % less` : `exit ${a.status}`}, ${a.ms.toFixed(0)} ms)`);
};
const events = read("docs/domain/events.yaml");
const model = q("find", ideas[0]);
const firstAgg = /^- (AGG-[A-Za-z0-9]+)/m.exec(model.out)?.[1] ?? /\bAGG-[A-Za-z0-9]+/.exec(events)?.[0];
const firstBc = [...(q("feature-pack", "--find", ideas[0]).out.matchAll(/^## (BC-[A-Za-z0-9]+) –/gm))][0]?.[1] ?? /\bBC-[A-Za-z0-9]+/.exec(events)?.[0];
if (firstAgg) row(`q aggregate ${firstAgg}`, ["aggregate", firstAgg], events + "\n" + read("docs/architecture/data-model.md"));
if (firstBc) row(`q context ${firstBc}`, ["context", firstBc], events + "\n" + read("docs/domain/context-map.md") + "\n" + read("docs/domain/context-map.as-is.md"));
if (adrFiles[0]) row(`q adr ${adrFiles[0].slice(0, 4)}`, ["adr", adrFiles[0].slice(0, 4)], read(`docs/adr/${adrFiles[0]}`));
row("q adr list", ["adr", "list"], adrFiles.map((f) => read(`docs/adr/${f}`)).join("\n"));
const conventions = read("docs/engineering/conventions.md");
const heading = /^## (.+)$/m.exec(conventions)?.[1];
if (heading) row(`q conventions "${heading}"`, ["conventions", heading], conventions);
row("q stories", ["stories"], read("docs/stories/BACKLOG.md"));
row("q gaps (all)", ["gaps"], read("docs/domain/gap-register.md"));
if (firstBc) row(`q gaps ${firstBc}`, ["gaps", firstBc], read("docs/domain/gap-register.md"));
row("q hotspots", ["hotspots"], events);
