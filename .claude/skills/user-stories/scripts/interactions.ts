/**
 * Proposes the interactions of a feature from the domain model – read-only; it writes nothing, because this directory is
 * pre-approved in the permissions.
 *
 *   node .claude/skills/user-stories/scripts/interactions.ts <slug>           # one line per pair
 *   node .claude/skills/user-stories/scripts/interactions.ts <slug> --json    # the same as data
 *
 * A pair is a candidate when a policy links an event of one story to the command of the other, when both stories have an
 * event in `fed_by` of the same read model, or when both name the same aggregate. The partners are the other open stories
 * of the feature (not the closing story) and the `done` stories of other features – at most 10 per story, the rest is
 * counted. A pair a spec interaction already holds is marked `(noted)`. Exit 0, also without a pair; exit 2 for a slug
 * no story and no spec names. The rules are in `lib/interactions.ts`; the rules for the spec itself are in
 * `lib/feature-spec.ts`.
 */
import { existsSync, readFileSync } from "node:fs";
import * as d from "../../../lib/discovery.ts";
import { parseFeature } from "../../../lib/feature-spec.ts";
import { type CandidateModel, type CandidateStory, DISCLAIMER, candidates, leftLine, pairLine } from "../../../lib/interactions.ts";

const args = process.argv.slice(2);
const json = args.includes("--json");
const slug = args.find((a) => !a.startsWith("-"));
if (!slug) {
  console.error("Usage: interactions.ts <feature-slug> [--json]");
  process.exit(2);
}

const { parsed } = d.loadStories();
const rows: CandidateStory[] = parsed
  .filter((s) => d.storyId(s))
  .map((s) => ({
    id: d.storyId(s),
    feature: d.featureOf(s.meta),
    type: String(s.meta.type),
    status: String(s.meta.status),
    aggregate: typeof s.meta.aggregate === "string" ? s.meta.aggregate : null,
    command: typeof s.meta.command === "string" ? s.meta.command : null,
    events: Array.isArray(s.meta.events) ? s.meta.events.filter((e: unknown): e is string => typeof e === "string") : [],
  }));

const specPath = d.featurePath(slug);
const hasSpec = specPath !== null && existsSync(specPath);
if (!hasSpec && !rows.some((s) => s.feature === slug)) {
  const known = [...new Set([...rows.map((s) => s.feature), ...d.featureFiles().map((f) => f.replace(/^.*[\\/]/, "").replace(/\.md$/, ""))])].filter(Boolean).sort();
  console.error(`No feature '${slug}': no story names it and there is no docs/features/${slug}.md.${known.length ? ` Known: ${known.join(", ")}.` : ""}`);
  process.exit(2);
}

const objects = (key: string): d.Obj[] => {
  const v = model?.[key];
  return Array.isArray(v) ? v.filter((x): x is d.Obj => typeof x === "object" && x !== null) : [];
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const model = d.loadEventsModel();
const candidateModel: CandidateModel = {
  policies: objects("policies").map((p) => ({ id: String(p.id), when: strings(p.when), then: strings(p.then) })),
  readModels: objects("read_models").map((r) => ({ id: String(r.id), fedBy: strings(r.fed_by) })),
  produces: new Map(objects("commands").map((c) => [String(c.id), strings(c.produces)])),
};

// The pairs a spec names already: every two stories of one interaction. A spec that cannot be read names none.
const noted = new Set<string>();
if (hasSpec) {
  const { spec } = parseFeature(slug, readFileSync(specPath, "utf8"));
  for (const i of spec?.interactions ?? []) {
    for (const a of i.stories) for (const b of i.stories) if (a < b) noted.add(`${a}|${b}`);
  }
}

const result = candidates(slug, rows, candidateModel, noted);
if (json) {
  console.log(JSON.stringify({ feature: slug, model: model !== null, ...result, note: DISCLAIMER }, null, 2));
} else {
  if (model === null) console.log("docs/domain/events.yaml cannot be read – no reason can be found.");
  console.log(result.pairs.length ? result.pairs.map(pairLine).join("\n") : `No candidate pairs for feature '${slug}'.`);
  for (const l of result.left) console.log(leftLine(l));
  console.log(DISCLAIMER);
}
