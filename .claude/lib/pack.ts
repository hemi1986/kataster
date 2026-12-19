/**
 * Pure helpers of the context pack (`skills/implement/scripts/story-context.ts`): they work on text and plain
 * objects, read no file and know no project root, so a test can call them with a fixture.
 *
 * The pack keeps what the implementation needs and points to the rest: a decided hotspot is one line, an ADR the
 * story does not name is one line, a data model or context map is the block of the story's own aggregate or context.
 * Nothing is dropped without a pointer to where the full text is.
 *
 * Same rules as the rest of the payload: Node >= 22.18, erasable TypeScript only. The one import is `feature-spec.ts`,
 * which is pure as well.
 */
import { buildingStory, type FeatureSpec, type FeatureStory, type Interaction } from "./feature-spec.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>;

/** The longest sentence the pack quotes. */
export const SENTENCE_MAX = 200;

/**
 * The first sentence of a text: up to the first `. `, `; ` or line end, whichever comes first (`e.g. `, `i.e. ` and
 * `vs. ` do not end it), without the closing `.` or `;`. A sentence longer than `max` is cut and ends with `…`.
 */
export function firstSentence(text: string, max = SENTENCE_MAX): string {
  const flat = text.trim();
  const stop = /(?<!\b(?:e\.g|i\.e|vs))\.\s|;\s|\n/.exec(flat);
  const sentence = (stop ? flat.slice(0, stop.index) : flat).trim().replace(/[.;]$/, "").replace(/\s+/g, " ");
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

/** A hotspot that is not `open` (the default) has been decided. */
export const isOpenHotspot = (h: Obj): boolean => (h.status ?? "open") === "open";

/** `- HS-n – first sentence of the resolution`; a hotspot without a resolution quotes its question instead. */
export function resolvedHotspotLine(h: Obj): string {
  const resolution = typeof h.resolution === "string" ? h.resolution.trim() : "";
  if (resolution) return `- ${h.id} – ${firstSentence(resolution)}`;
  return `- ${h.id} – ${firstSentence(typeof h.question === "string" ? h.question : "")} (no resolution recorded)`;
}

/** Splits picked hotspots into the open ones (the full item) and the decided ones (one line each). */
export function splitHotspots(hotspots: Obj[]): { open: Obj[]; resolved: string[] } {
  return {
    open: hotspots.filter(isOpenHotspot),
    resolved: hotspots.filter((h) => !isOpenHotspot(h)).map(resolvedHotspotLine),
  };
}

/** Statuses of an ADR that no longer binds; such an ADR is not listed unless a story names it. */
const RETIRED_ADR_STATUS = /^(superseded|rejected|deprecated)/i;

export interface AdrInfo {
  /** File name, `0042-use-events.md`. */
  file: string;
  title: string;
  /** The `status:` of the frontmatter; empty when there is none. */
  status: string;
}

export const adrNumber = (file: string): string => file.slice(0, 4);

/** The ADR of a file: title, `status:` and `date:` of the frontmatter and the text below the title (frontmatter cut off). */
export function parseAdr(file: string, raw: string): AdrInfo & { date: string; body: string } {
  const text = raw.replaceAll("\r\n", "\n");
  const hasFront = text.startsWith("---\n") && text.indexOf("\n---", 4) !== -1;
  const front = hasFront ? text.slice(4, text.indexOf("\n---", 4)) : "";
  const rest = hasFront ? text.slice(text.indexOf("\n---", 4) + 4).replace(/^\n/, "") : text;
  return {
    file,
    title: /^# (.+)$/m.exec(text)?.[1] ?? file,
    status: /^status:\s*(.+)$/m.exec(front)?.[1].trim().replace(/^["']|["']$/g, "") ?? "",
    // `[ \t]*`, not `\s*`: an empty `date:` must not take the next line.
    date: /^date:[ \t]*(.*)$/m.exec(front)?.[1].trim().replace(/^["']|["']$/g, "") ?? "",
    body: rest.trim().replace(/^# .*\n/, "").trim(),
  };
}
export const isRetiredAdr = (a: AdrInfo): boolean => RETIRED_ADR_STATUS.test(a.status.trim());

/** `- 0042 Title`, then `(status)` unless it is `accepted`, then ` – full text below` for an ADR the story names. */
export function adrLine(a: AdrInfo, mentioned: boolean): string {
  const status = a.status.trim();
  const note = status.toLowerCase() === "accepted" ? "" : ` (${status || "no status"})`;
  return `- ${adrNumber(a.file)} ${a.title}${note}${mentioned ? " – full text below" : ""}`;
}

/** The ADR list of the pack: the files line, then the ADRs that bind and those the story names, in file order. */
export function adrListLines(adrs: AdrInfo[], mentioned: Set<string>): string[] {
  const shown = adrs.filter((a) => !isRetiredAdr(a) || mentioned.has(a.file));
  const hidden = adrs.length - shown.length;
  return [
    `Files: \`docs/adr/NNNN-*.md\`.${hidden ? ` Not listed: ${hidden} superseded, rejected or deprecated.` : ""}`,
    "",
    ...shown.map((a) => adrLine(a, mentioned.has(a.file))),
  ];
}

const FENCE = /^\s*(```|~~~)/;
const lineLevel = (line: string): number => /^(#{1,6})\s+\S/.exec(line)?.[1].length ?? 0;

/** Per line: is it inside a code fence (the fence lines included)? A `#` there is no heading. */
function fencedLines(lines: string[]): boolean[] {
  let open = false;
  return lines.map((line) => {
    if (FENCE.test(line)) open = !open;
    return open || FENCE.test(line);
  });
}

/**
 * The blocks of a Markdown text whose heading (level 2 to 4) `match` accepts; `title` is the heading without its
 * `#`s. A block runs to the next heading of the same or a higher level; headings inside a code fence do not count.
 */
export function headingBlocks(text: string, match: (title: string) => boolean): { level: number; text: string }[] {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const fenced = fencedLines(lines);
  const blocks: { level: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const level = fenced[i] ? 0 : lineLevel(lines[i]);
    if (level < 2 || level > 4 || !match(lines[i].replace(/^#+\s+/, "").trim())) continue;
    const block = [lines[i]];
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = fenced[j] ? 0 : lineLevel(lines[j]);
      if (next && next <= level) break;
      block.push(lines[j]);
    }
    blocks.push({ level, text: block.join("\n").trim() });
  }
  return blocks;
}

/** Moves every heading of a block (outside code fences) so that its first one has level `to`. */
export function setHeadingLevel(block: string, to: number): string {
  const lines = block.split("\n");
  const delta = to - lineLevel(lines[0]);
  if (!delta) return block;
  const fenced = fencedLines(lines);
  return lines
    .map((line, i) => {
      const level = fenced[i] ? 0 : lineLevel(line);
      return level ? `${"#".repeat(Math.min(6, Math.max(1, level + delta)))}${line.slice(level)}` : line;
    })
    .join("\n");
}

/** A heading that names `id` as a whole ID – with or without backticks, but not `AGG-OrderLine` for `AGG-Order`. */
export function headingNames(title: string, id: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`).test(title);
}

/**
 * The data model blocks of the given aggregates, each as a level-3 block. Reads both layouts the templates have had:
 * `### AGG-… – name` under `## Aggregates`, and `## Name (`AGG-…`, context BC-…)`.
 */
export function dataModelBlocks(dataModel: string, aggregates: Iterable<string>): string[] {
  const ids = [...aggregates];
  if (!ids.length) return [];
  return headingBlocks(dataModel, (title) => ids.some((id) => headingNames(title, id))).map((b) => setHeadingLevel(b.text, 3));
}

/** The `**Term**:` entries of a glossary text: the term and the entry up to the next heading. */
export function glossaryEntries(glossary: string): { term: string; text: string }[] {
  const out: { term: string; text: string }[] = [];
  for (const block of `\n${glossary.replaceAll("\r\n", "\n")}`.split(/\n(?=\*\*[^*]+\*\*:?\s*\n)/).slice(1)) {
    const term = /^\*\*(.+?)\*\*/.exec(block)?.[1].replace(/:$/, "");
    if (term) out.push({ term, text: block.split(/\n(?=#)/)[0].trim() });
  }
  return out;
}

/** The entries whose term the story text uses (case-insensitive, at the start of a word). */
export function usedGlossaryEntries(entries: { term: string; text: string }[], storyText: string): string[] {
  const lower = storyText.toLowerCase();
  return entries
    .filter(({ term }) => new RegExp(`\\b${term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(lower))
    .map((e) => e.text);
}

// --------------------------------------------------------------------------
// The feature around a story (docs/features/<slug>.md, rules in lib/feature-spec.ts)
// --------------------------------------------------------------------------
export interface FeatureSectionInput {
  slug: string;
  /** The story the pack is for. */
  id: string;
  /** Every story, from `featureStories` (`lib/discovery.ts`). */
  stories: Map<string, FeatureStory>;
  titles: Map<string, string>;
  /** The spec file as `parseFeature` read it; null when there is no file. */
  file: { path: string; spec: FeatureSpec | null; errors: string[] } | null;
}

/** The other stories of the feature that are not superseded, in ID order. */
export function featureOthers(slug: string, id: string, stories: Map<string, FeatureStory>): string[] {
  return [...stories.values()]
    .filter((s) => s.feature === slug && s.id !== id && s.status !== "superseded")
    .map((s) => s.id)
    .sort();
}

const OUT_NONE = /^[-*]\s+none\s*$/i;
const CLOSING_NOTE =
  "This story checks the finished feature. Write the scenarios as tests against what is there. Where one is red, " +
  "fix the code as far as the documented rules say what is right; where they do not, the story is blocked.";
const OTHER_BUILDS_NOTE =
  "An interaction another story builds is not missing here: do not build it, and do not report it as a finding. " +
  "A merge blocker is reported in any case.";

interface Shown {
  interaction: Interaction;
  /** What the story does with it: builds it, leaves it to the building story, or the order is not settled. */
  role: "builds" | "elsewhere" | "unordered";
  building: string | null;
}

/** The interactions that name the story, each with the building story (3.3). A closing story is named by none. */
function shown(input: FeatureSectionInput): Shown[] {
  const spec = input.file?.spec;
  if (!spec) return [];
  return spec.interactions
    .filter((i) => i.stories.includes(input.id))
    .map((interaction) => {
      const b = buildingStory(interaction, input.slug, input.stories);
      if (!b.ok) return { interaction, role: "unordered", building: null };
      return { interaction, role: b.id === input.id ? "builds" : "elsewhere", building: b.id };
    });
}

const isClosing = (input: FeatureSectionInput): boolean => input.stories.get(input.id)?.type === "feature-check";

/**
 * The rule IDs the feature section adds to the IDs the pack picks from the model: the interactions this story builds,
 * the ones without a settled order and – for the closing story – all of them. `temporary` has no ID, and an
 * interaction another story builds adds none: one line is enough there.
 */
export function featureRuleIds(input: FeatureSectionInput): string[] {
  const spec = input.file?.spec;
  if (!spec || !featureOthers(input.slug, input.id, input.stories).length) return [];
  const rules = isClosing(input)
    ? spec.interactions.map((i) => i.rule)
    : shown(input).filter((r) => r.role !== "elsewhere").map((r) => r.interaction.rule);
  return [...new Set(rules.filter((r): r is string => r !== null))];
}

/**
 * The part of the pack that shows the feature around the story: goal, limit, the other stories and the interactions
 * this story takes part in – nothing about the others. Empty for a story without a feature or one that is the
 * only story of it. Lines, no trailing blank line.
 */
export function featureSection(input: FeatureSectionInput): string[] {
  const { slug, id, stories, titles, file } = input;
  const others = featureOthers(slug, id, stories);
  if (!others.length) return [];
  const closing = isClosing(input);
  const path = file?.path ?? "";
  const out: string[] = [`## Feature \`${slug}\`${file ? ` (\`${path}\`)` : ""}`, ""];

  if (file && !file.spec) {
    out.push(`\`${path}\` cannot be read – run the spec linter`, "");
  } else if (file?.spec) {
    // An empty section is an error in the linter, never a label with nothing under it.
    if (file.spec.goal.trim()) out.push(file.spec.goal, "");
    const limit = file.spec.outOfScope.trim();
    if (limit && !OUT_NONE.test(limit)) out.push("**Out of scope of the feature:**", "", limit, "");
  }

  out.push("### Stories of the feature", "");
  for (const sid of [...others, id].sort()) {
    const mark = sid === id ? "**this story**" : `**${stories.get(sid)?.status ?? "?"}**`;
    out.push(`- ${sid} – ${titles.get(sid) ?? "(missing)"} – ${mark}`);
  }
  out.push("");

  if (file?.spec && file.errors.length) {
    out.push(`\`${path}\` has errors – an interaction may be missing here; run the spec linter`, "");
  }
  if (!file?.spec) return trimEnd(out);

  if (closing) {
    if (file.spec.interactions.length) {
      out.push("### Interactions of the feature", "");
      for (const i of file.spec.interactions) out.push(`- ${i.stories.join(", ")} · ${i.rule ?? "temporary"} – ${i.text}`);
      out.push("");
    }
    out.push(CLOSING_NOTE);
    return out;
  }

  const rows = shown(input);
  if (!rows.length) return trimEnd(out);
  out.push("### Interactions of this story", "");
  for (const { interaction: i, role, building } of rows) {
    const lead =
      role === "unordered" ? "**Order not settled.**"
      : i.rule === null ? (role === "builds" ? "**This story ends this state.**" : `**Temporary until ${building} – leave it.**`)
      : role === "builds" ? "**This story builds and tests it.**"
      : `**Not here – ${building} builds it.**`;
    out.push(`- ${lead} With ${i.stories.filter((x) => x !== id).join(", ")} · ${i.rule ?? "temporary"} – ${i.text}`);
  }
  out.push("", OTHER_BUILDS_NOTE);
  return out;
}

const trimEnd = (lines: string[]): string[] => {
  const out = [...lines];
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
};
