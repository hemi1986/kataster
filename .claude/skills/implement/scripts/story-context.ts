/**
 * Builds the context pack for one story as Markdown: everything the implementation needs from discovery,
 * collected deterministically instead of by searching.
 *
 *   - the name of the story branch and the story's lane (lib/lane.ts)
 *   - the story itself and the exact test titles its scenarios need
 *   - dependencies and their status
 *   - the feature around the story: goal, limit, the other stories and the interactions it takes part in, from
 *     `docs/features/<slug>.md` (a closing story gets all of them); the rule IDs of those it builds join the model below
 *   - from events.yaml: linked events, the commands producing them (with rules), their aggregates (with invariants),
 *     policies triggered by the events, every other ID the story mentions (read models, policies, hotspots, …)
 *     and the hotspots referring to any of these – an open hotspot in full, a decided one as one line
 *   - glossary entries of every term the story uses, from the files of `glossary` in project.json (CONTEXT.md)
 *   - the data model block of the story's aggregate
 *   - ADRs: those the story mentions in full, the others that still bind as a list
 *   - answered open questions about the story
 *
 * Usage: node story-context.ts ST-010 [> file]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as d from "../../../lib/discovery.ts";
import * as e from "../../../lib/engineering.ts";
import { parseFeature } from "../../../lib/feature-spec.ts";
import { describeLane, storyLane } from "../../../lib/lane.ts";
import * as pack from "../../../lib/pack.ts";
import { yamlBlock } from "../../../lib/query.ts";
import * as research from "../../../lib/research.ts";
import { storyBranch } from "../../../lib/worker.ts";

const id = process.argv[2]?.toUpperCase();
if (!id) {
  console.error("Usage: node story-context.ts ST-NNN");
  process.exit(1);
}
let story: d.Story;
try {
  story = e.findStory(id);
} catch (err) {
  console.error(String(err instanceof Error ? err.message : err));
  process.exit(1);
}
const stories = e.storiesById();
const list = (v: unknown): string[] => (Array.isArray(v) ? v : []);
const read = (p: string): string => (existsSync(p) ? readFileSync(p, "utf8") : "");
const storyText = read(story.path);
const out: string[] = [`# Context pack – ${id}: ${story.meta.title}`, ""];

// Branch
out.push("## Branch", "", `\`${storyBranch(story.path)}\``, "");

// Lane: read from the story's type and risk – nobody picks it.
out.push("## Lane", "", `\`${describeLane(storyLane(story.meta))}\``, "");

// Story
out.push("## Story file", "", `\`${d.rel(story.path)}\``, "", "````markdown", storyText.trimEnd(), "````", "");
if (d.hasScenarios(story.meta)) {
  out.push("## Test titles (exact)", "", "Every scenario gets one test with exactly this title:", "");
  for (const sc of e.scenarioTitles(story)) out.push(`- \`${e.testTitle(id, sc)}\``);
  out.push("");
} else {
  out.push("## Acceptance checklist", "", "Tick each item (`- [x]`) in the story file when it is done.", "");
}
// The feature around the story. Read with `parseFeature`, not `featureCheck`: the pack shows what the file says, and a
// closed feature keeps its errors visible.
const slug = d.featureOf(story.meta);
const featureInput = ((): pack.FeatureSectionInput | null => {
  if (slug === null) return null;
  const path = d.featurePath(slug);
  const text = path !== null && existsSync(path) ? readFileSync(path, "utf8") : null;
  const parsed = text === null ? null : parseFeature(slug, text);
  return {
    slug,
    id,
    stories: d.featureStories(stories),
    titles: new Map([...stories].map(([sid, s]) => [sid, String(s.meta.title ?? "")])),
    file: parsed === null ? null : { path: d.rel(path as string), spec: parsed.spec, errors: parsed.errors },
  };
})();
const featureLines = featureInput ? pack.featureSection(featureInput) : [];
const inFeature = new Set(featureInput && featureLines.length ? pack.featureOthers(featureInput.slug, id, featureInput.stories) : []);

const deps = d.dependenciesOf(story, stories).filter((dep) => !(story.meta.type === d.FEATURE_CHECK && inFeature.has(dep)));
if (deps.length) {
  out.push("## Dependencies", "");
  for (const dep of deps) {
    const s = stories.get(dep);
    out.push(`- ${dep} – ${s?.meta.title ?? "(missing)"} – **${s?.meta.status ?? "?"}**`);
  }
  out.push("");
}
if (featureLines.length) out.push(...featureLines, "");

// Research sources: evidence the story cites. Expiry is advisory, but a missing or invalid file is a finding.
const sources = research.sourceRefs(story.meta);
if (sources.length) {
  out.push(
    "## Research sources",
    "",
    "Research is evidence, not a specification. When a scenario depends on a cited finding, read the file before implementing it.",
    "",
  );
  for (const ref of sources) {
    if (!research.isLocalResearchRef(ref)) {
      out.push(`- ${ref}`);
      continue;
    }
    const state = research.researchStatus(research.researchPath(ref));
    if (state.status === "missing" || state.status === "invalid") {
      out.push(`- \`${ref}\` – **${state.status.toUpperCase()}**`);
      continue;
    }
    const detail = [
      state.question ? `question: ${state.question}` : "",
      state.retrieved ? `retrieved ${state.retrieved}` : "",
      state.expires ? `expires ${state.expires}` : "",
      state.status === "expired" ? "**EXPIRED**" : "",
    ].filter(Boolean);
    out.push(`- \`${ref}\`${detail.length ? ` – ${detail.join(" · ")}` : ""}`);
  }
  out.push("");
}

// Domain model
const model = d.loadEventsModel();
const aggregates = new Set<string>();
if (model) {
  const idx = d.indexModel(model);
  const items = (key: string): d.Obj[] => (model[key] ?? []) as d.Obj[];
  const picked = new Map<string, d.Obj>();
  const pick = (x: string) => {
    const item = idx.get(x);
    if (item) picked.set(x, item);
  };
  const events = list(story.meta.events);
  events.forEach(pick);
  for (const c of items("commands")) if (list(c.produces).some((ev) => events.includes(ev))) pick(c.id);
  for (const p of items("policies")) if (list(p.when).some((ev) => events.includes(ev))) pick(p.id);
  for (const m of storyText.matchAll(/\b(?:AGG|EVT|CMD|POL|RM|HS|ACT|EXT)-[A-Za-z0-9]+\b/g)) pick(m[0]);
  if (featureInput) pack.featureRuleIds(featureInput).forEach(pick);
  for (const item of picked.values()) if (item.aggregate) aggregates.add(item.aggregate);
  aggregates.forEach(pick);
  const ids = new Set(picked.keys());
  for (const h of items("hotspots")) if (list(h.refs).some((r) => ids.has(r))) pick(h.id);

  // An open hotspot is a question the implementation must not decide: it stays in full. A decided one is a line.
  const { open: openHotspots, resolved: resolvedHotspots } = pack.splitHotspots([...picked.values()].filter((x) => x.id.startsWith("HS-")));
  const hidden = new Set([...picked.values()].filter((x) => x.id.startsWith("HS-") && !openHotspots.includes(x)).map((x) => x.id));
  const order = ["EVT", "CMD", "AGG", "POL", "RM", "ACT", "EXT", "HS"];
  const sorted = [...picked.values()]
    .filter((x) => !hidden.has(x.id))
    .sort((a, b) => order.indexOf(a.id.split("-")[0]) - order.indexOf(b.id.split("-")[0]) || a.id.localeCompare(b.id));
  out.push("## Event storming model (`docs/domain/events.yaml`)", "");
  if (sorted.length) out.push(yamlBlock(sorted), "");
  if (resolvedHotspots.length) {
    out.push(
      "### Resolved hotspots (decisions)",
      "",
      ...resolvedHotspots,
      "",
      "Full text: `docs/domain/events.yaml` (the hotspot by its ID).",
      "",
    );
  }
}

// Glossary: every file of `glossary` in project.json (default CONTEXT.md), the terms the story uses
const glossaryFiles = e.glossaryFiles();
const glossaryHits = glossaryFiles.flatMap((file) => pack.usedGlossaryEntries(pack.glossaryEntries(read(file)), storyText));
if (glossaryHits.length) {
  const names = glossaryFiles.map((file) => `\`${d.rel(file)}\``).join(", ");
  out.push(`## Glossary (${names}, terms used by the story)`, "", ...glossaryHits.flatMap((x) => [x, ""]));
}

// Context maps: the target says where the story belongs, the as-is map says what the code does today.
const contextIds = new Set<string>();
if (typeof story.meta.context === "string") contextIds.add(story.meta.context);
for (const match of storyText.matchAll(/\bBC-[A-Za-z0-9]+\b/g)) contextIds.add(match[0]);

function contextBlocks(path: string): string[] {
  return pack
    .headingBlocks(read(path), (title) => {
      const bc = /^(BC-[A-Za-z0-9]+)\b/.exec(title)?.[1];
      return bc !== undefined && contextIds.has(bc);
    })
    .map((b) => b.text);
}

const targetBlocks = contextBlocks(join(d.ROOT, "docs", "domain", "context-map.md"));
const asIsBlocks = contextBlocks(join(d.ROOT, "docs", "domain", "context-map.as-is.md"));
if (targetBlocks.length || asIsBlocks.length) {
  out.push("## Context maps", "");
  if (targetBlocks.length) out.push("### Target (`docs/domain/context-map.md`)", "", ...targetBlocks.flatMap((block) => [block, ""]));
  if (asIsBlocks.length) out.push("### As-is (`docs/domain/context-map.as-is.md`)", "", ...asIsBlocks.flatMap((block) => [block, ""]));
}

// Data model: the block of the story's aggregate; a task story names its aggregates in the text. Both layouts of the
// templates are read (`### AGG-… – name` under `## Aggregates`, `## Name (`AGG-…`)`).
const dataModelIds = new Set<string>();
if (typeof story.meta.aggregate === "string") dataModelIds.add(story.meta.aggregate);
if (!d.isDomain(story.meta)) for (const m of storyText.matchAll(/\bAGG-[A-Za-z0-9]+\b/g)) dataModelIds.add(m[0]);
const dataModelHits = pack.dataModelBlocks(read(join(d.ROOT, "docs", "architecture", "data-model.md")), dataModelIds.size ? dataModelIds : aggregates);
if (dataModelHits.length) out.push("## Data model (`docs/architecture/data-model.md`)", "", ...dataModelHits.flatMap((block) => [block, ""]));

// ADRs: one line each for those that still bind; the ones the story names in full. Retired ones are not listed.
const adrDir = join(d.ROOT, "docs", "adr");
if (existsSync(adrDir)) {
  const files = readdirSync(adrDir).filter((f) => /^\d{4}-.*\.md$/.test(f)).sort();
  const mentioned = new Set(
    files.filter((f) => storyText.includes(f) || new RegExp(`\\bADR[ -]?${pack.adrNumber(f)}\\b`).test(storyText)),
  );
  const info = (f: string): pack.AdrInfo => pack.parseAdr(f, read(join(adrDir, f)));
  out.push("## ADRs (`docs/adr/`)", "", ...pack.adrListLines(files.map(info), mentioned), "");
  for (const f of files.filter((x) => mentioned.has(x))) {
    out.push(`### ${f}`, "", pack.parseAdr(f, read(join(adrDir, f))).body, "");
  }
}

// Open questions
const oq = read(join(d.STORIES_DIR, "OPEN_QUESTIONS.md"));
const rows = oq.split("\n").filter((l) => l.startsWith("|") && new RegExp(`\\b${id}\\b`).test(l));
if (rows.length) out.push("## Open questions about this story", "", "| Story/artifact | Question | Since | Answer |", "|---|---|---|---|", ...rows, "");

console.log(out.join("\n"));
