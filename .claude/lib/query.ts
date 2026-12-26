/**
 * The queries behind `skills/domain-model/scripts/q.ts`: one element of the discovery model, one context, the ADR list,
 * the gap register rows of a context – read by a question instead of by opening a whole file.
 *
 * Pure: every function takes a `QueryData` (what the script read from the files) and returns text plus the same
 * content as plain data (`--json`). No file is read here and no project root is known, so a test can call them with a
 * fixture. The files stay the only source: there is no index to invalidate.
 *
 * Rules every answer follows:
 *   - an element comes with its own fields; a linked element is only `ID – Name`
 *   - what is left out says so (`n decided`, `n more`) and where the full text is
 *   - an unknown ID is an error (`QueryError`, exit 2) and names the three nearest IDs
 *
 * Same rules as the rest of the payload: Node >= 22.18, erasable TypeScript only.
 */
import { stringify } from "yaml";
import { buildingStory, type FeatureSpec, type FeatureStory } from "./feature-spec.ts";
import * as pack from "./pack.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Obj = Record<string, any>;

const MODEL_KEYS = [
  "actors", "external_systems", "bounded_contexts", "aggregates", "events",
  "commands", "policies", "read_models", "hotspots", "flows",
] as const;

export interface StoryRow {
  id: string;
  status: string;
  type: string;
  title: string;
  feature: string | null;
  context: string | null;
  aggregate: string | null;
  /** From `dependenciesOf`: a closing story's dependencies include the stories of its feature. */
  deps: string[];
  file: string;
}

export interface AdrDoc extends pack.AdrInfo {
  /** Repository path: `docs/adr/…`, or `docs/adr/superseded/…`. */
  path: string;
  /** The `date:` of the frontmatter; empty when there is none. */
  date: string;
  /** The text without the frontmatter and the `# Title` line. */
  body: string;
}

export interface GlossaryEntry {
  term: string;
  text: string;
}

export interface ResearchRow {
  file: string;
  topic: string;
  question: string;
  retrieved: string;
  expires: string;
}

export interface FeatureFile {
  slug: string;
  /** null when an error leaves nothing to read. */
  spec: FeatureSpec | null;
  errors: string[];
}

/** Everything a query can ask about, as the script read it. A missing file is an empty text or list. */
export interface QueryData {
  model: Obj | null;
  stories: StoryRow[];
  /** The spec files of `docs/features/`, parsed; a feature that only stories name has no entry. */
  features: FeatureFile[];
  adrs: AdrDoc[];
  glossary: GlossaryEntry[];
  targetMap: string;
  asIsMap: string;
  gapRegister: string;
  dataModel: string;
  conventions: string;
  research: ResearchRow[];
}

export interface Answer {
  text: string;
  data: unknown;
}

/** A question the data cannot answer (unknown ID, no such section): the script prints it and exits 2. */
export class QueryError extends Error {}

// --------------------------------------------------------------------------
// Model access
// --------------------------------------------------------------------------
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const items = (model: Obj | null, key: string): Obj[] => (Array.isArray(model?.[key]) ? (model?.[key] as Obj[]) : []);

type Index = Map<string, Obj>;

function indexOf(model: Obj | null): Index {
  const idx: Index = new Map();
  for (const key of MODEL_KEYS) {
    for (const item of items(model, key)) if (typeof item?.id === "string" && !idx.has(item.id)) idx.set(item.id, item);
  }
  return idx;
}

const KIND: Record<string, string> = {
  ACT: "actor", EXT: "external system", BC: "bounded context", AGG: "aggregate", EVT: "event", CMD: "command",
  POL: "policy", RM: "read model", HS: "hotspot", FLOW: "flow", ST: "story",
};
const prefix = (id: string): string => id.split("-")[0];
const kindOf = (id: string): string => KIND[prefix(id)] ?? "element";

/** The name of an element; a hotspot has none and is named by its question. */
function nameOf(item: Obj): string {
  if (typeof item.name === "string" && item.name) return item.name;
  if (typeof item.question === "string") return pack.firstSentence(item.question, 80);
  return String(item.id);
}

/** `ID – Name`, or the bare ID when the model does not know it. */
const refLine = (idx: Index, id: string): string => {
  const item = idx.get(id);
  return item ? `${id} – ${nameOf(item)}` : id;
};

const LINK_FIELDS = ["aggregate", "context", "actor", "produces", "when", "then", "fed_by", "used_by", "refs", "sequence"];

/** A copy of the element in which every linked ID reads `ID – Name`. */
function linked(item: Obj, idx: Index): Obj {
  const out: Obj = { ...item };
  for (const key of LINK_FIELDS) {
    const value = item[key];
    if (typeof value === "string") out[key] = refLine(idx, value);
    else if (Array.isArray(value)) out[key] = value.map((v) => (typeof v === "string" ? refLine(idx, v) : v));
  }
  return out;
}

/** The YAML block of elements as the context pack and `q` print them. One renderer for both. */
export function yamlBlock(elements: Obj[]): string {
  return ["```yaml", stringify(elements, { lineWidth: 0 }).trimEnd(), "```"].join("\n");
}

/** The contexts an element belongs to: its own, its aggregate's, or those of what it reacts to or is fed by. */
function contextsOf(item: Obj, idx: Index, depth = 0): Set<string> {
  const out = new Set<string>();
  if (depth > 3) return out;
  const id = String(item.id ?? "");
  if (prefix(id) === "BC") out.add(id);
  if (typeof item.context === "string") out.add(item.context);
  if (!out.size && typeof item.aggregate === "string") {
    const context = idx.get(item.aggregate)?.context;
    if (typeof context === "string") out.add(context);
  }
  if (!out.size) {
    for (const ref of [...list(item.when), ...list(item.then), ...list(item.fed_by)]) {
      const other = idx.get(ref);
      if (other) for (const c of contextsOf(other, idx, depth + 1)) out.add(c);
    }
  }
  return out;
}

const inContext = (item: Obj, idx: Index, bc: string): boolean => contextsOf(item, idx).has(bc);

/** Hotspots that refer to any of the given IDs. */
const hotspotsFor = (model: Obj | null, ids: Set<string>): Obj[] =>
  items(model, "hotspots").filter((h) => list(h.refs).some((r) => ids.has(r)));

// --------------------------------------------------------------------------
// Unknown IDs
// --------------------------------------------------------------------------
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

/** The `n` known IDs closest to `id` – by edit distance, the same kind of element first. */
export function nearest(id: string, known: string[], n = 3): string[] {
  const want = id.toLowerCase();
  const score = (k: string): number =>
    distance(want, k.toLowerCase()) - (prefix(k).toLowerCase() === prefix(want) ? 2 : 0) - (k.toLowerCase().includes(want) ? 3 : 0);
  return [...known].sort((a, b) => score(a) - score(b) || a.localeCompare(b)).slice(0, n);
}

function unknown(what: string, id: string, known: string[], describe: (k: string) => string): never {
  const close = nearest(id, known);
  throw new QueryError(`Unknown ${what} '${id}'.${close.length ? ` Nearest: ${close.map(describe).join("; ")}.` : ""}`);
}

/** Resolves an ID – exact, else ignoring case – or ends with the three nearest ones. */
function resolve(idx: Index, id: string): Obj {
  const exact = idx.get(id);
  if (exact) return exact;
  const lower = [...idx.keys()].find((k) => k.toLowerCase() === id.toLowerCase());
  if (lower) return idx.get(lower) as Obj;
  return unknown("ID", id, [...idx.keys()], (k) => refLine(idx, k));
}

// --------------------------------------------------------------------------
// q <ID>
// --------------------------------------------------------------------------
export function element(data: QueryData, id: string): Answer {
  if (/^ST-/i.test(id)) {
    const story = data.stories.find((s) => s.id.toLowerCase() === id.toLowerCase());
    if (!story) return unknown("story", id, data.stories.map((s) => s.id), (k) => storyLine(data.stories.find((s) => s.id === k) as StoryRow));
    return { text: `${storyLine(story)}\n\nFile: \`${story.file}\``, data: story };
  }
  const idx = indexOf(data.model);
  const item = resolve(idx, id);
  return {
    text: [`## ${refLine(idx, item.id)} (${kindOf(item.id)})`, "", yamlBlock([linked(item, idx)])].join("\n"),
    data: item,
  };
}

// --------------------------------------------------------------------------
// q aggregate / q context
// --------------------------------------------------------------------------
const invariantCount = (a: Obj): number => list(a.invariants).length;

export function aggregate(data: QueryData, id: string): Answer {
  const idx = indexOf(data.model);
  const agg = resolve(idx, id);
  if (prefix(agg.id) !== "AGG") throw new QueryError(`'${agg.id}' is a ${kindOf(agg.id)}, not an aggregate. Try \`q ${agg.id}\`.`);
  const commands = items(data.model, "commands").filter((c) => c.aggregate === agg.id);
  const events = items(data.model, "events").filter((e) => e.aggregate === agg.id);
  const ids = new Set([agg.id, ...commands.map((c) => c.id), ...events.map((e) => e.id)]);
  const { open, resolved } = pack.splitHotspots(hotspotsFor(data.model, ids));
  const blocks = pack.dataModelBlocks(data.dataModel, [agg.id]);

  const text: string[] = [`## ${refLine(idx, agg.id)}`, "", yamlBlock([linked(agg, idx)]), ""];
  text.push("### Commands", "", ...(commands.length ? commands.map((c) => `- ${refLine(idx, c.id)} → ${list(c.produces).join(", ")}`) : ["- none"]), "");
  text.push("### Events", "", ...(events.length ? events.map((e) => `- ${refLine(idx, e.id)}`) : ["- none"]), "");
  text.push("### Open hotspots", "", ...(open.length ? [yamlBlock(open.map((h) => linked(h, idx)))] : ["- none"]), "");
  if (resolved.length) text.push("### Decided hotspots", "", ...resolved, "", "Full text: `q <HS-n>`.", "");
  text.push("### Data model", "", ...(blocks.length ? blocks.flatMap((b) => [pack.setHeadingLevel(b, 4), ""]) : ["- no block for this aggregate in `docs/architecture/data-model.md`", ""]));
  return {
    text: text.join("\n").trimEnd(),
    data: {
      aggregate: agg,
      commands: commands.map((c) => c.id),
      events: events.map((e) => e.id),
      openHotspots: open,
      decidedHotspots: resolved,
      dataModel: blocks,
    },
  };
}

/** The members of a context: its aggregates, commands, events, policies, read models. */
function members(model: Obj | null, idx: Index, bc: string): Obj[] {
  const out: Obj[] = [];
  for (const key of ["aggregates", "commands", "events", "policies", "read_models"]) {
    for (const item of items(model, key)) if (inContext(item, idx, bc)) out.push(item);
  }
  return out;
}

export function context(data: QueryData, id: string): Answer {
  const idx = indexOf(data.model);
  const bc = resolve(idx, id);
  if (prefix(bc.id) !== "BC") throw new QueryError(`'${bc.id}' is a ${kindOf(bc.id)}, not a bounded context. Try \`q ${bc.id}\`.`);
  const all = members(data.model, idx, bc.id);
  const of = (prefixName: string) => all.filter((m) => prefix(m.id) === prefixName);
  const aggregates = of("AGG");
  const commands = of("CMD");
  const events = of("EVT");
  const { open, resolved } = pack.splitHotspots(hotspotsFor(data.model, new Set([bc.id, ...all.map((m) => m.id)])));
  const maps = (label: string, text: string): string[] => {
    const blocks = pack.headingBlocks(text, (title) => pack.headingNames(title, bc.id));
    return blocks.length ? [`### ${label}`, "", ...blocks.flatMap((b) => [pack.setHeadingLevel(b.text, 4), ""])] : [];
  };

  const text: string[] = [`## ${refLine(idx, bc.id)}`, "", yamlBlock([bc]), ""];
  text.push(
    "### Aggregates",
    "",
    ...(aggregates.length
      ? aggregates.map((a) => `- ${refLine(idx, a.id)} – ${aggregateStatusOf(a)} – ${invariantCount(a)} invariant${invariantCount(a) === 1 ? "" : "s"}`)
      : ["- none"]),
    "",
  );
  text.push("### Commands", "", ...(commands.length ? commands.map((c) => `- ${refLine(idx, c.id)} → ${list(c.produces).join(", ")}`) : ["- none"]), "");
  text.push("### Events", "", ...(events.length ? events.map((e) => `- ${refLine(idx, e.id)}`) : ["- none"]), "");
  text.push("### Open hotspots", "", ...(open.length ? [yamlBlock(open.map((h) => linked(h, idx)))] : ["- none"]), "");
  if (resolved.length) text.push(`${resolved.length} decided hotspot${resolved.length === 1 ? "" : "s"}: \`q hotspots ${bc.id} --all\`.`, "");
  text.push(...maps("Target context map", data.targetMap), ...maps("As-is context map", data.asIsMap));
  return {
    text: text.join("\n").trimEnd(),
    data: {
      context: bc,
      aggregates: aggregates.map((a) => ({ id: a.id, status: aggregateStatusOf(a), invariants: invariantCount(a) })),
      commands: commands.map((c) => c.id),
      events: events.map((e) => e.id),
      openHotspots: open,
      decidedHotspots: resolved.length,
    },
  };
}

const aggregateStatusOf = (a: Obj): string => (typeof a.status === "string" ? a.status : "target");

// --------------------------------------------------------------------------
// q hotspots / q term
// --------------------------------------------------------------------------
export function hotspots(data: QueryData, bc: string | null, all: boolean): Answer {
  const idx = indexOf(data.model);
  let spots = items(data.model, "hotspots");
  if (bc) {
    const context = resolve(idx, bc);
    if (prefix(context.id) !== "BC") throw new QueryError(`'${context.id}' is a ${kindOf(context.id)}, not a bounded context.`);
    spots = hotspotsFor(data.model, new Set([context.id, ...members(data.model, idx, context.id).map((m) => m.id)]));
  }
  const { open, resolved } = pack.splitHotspots(spots);
  const text: string[] = [open.length ? yamlBlock(open.map((h) => linked(h, idx))) : "No open hotspots."];
  if (all && resolved.length) text.push("", "Decided:", "", ...resolved);
  else if (resolved.length) text.push("", `${resolved.length} decided – \`q hotspots${bc ? ` ${bc}` : ""} --all\`.`);
  return { text: text.join("\n"), data: { open, decided: all ? resolved : resolved.length } };
}

export function term(data: QueryData, word: string): Answer {
  const hits = data.glossary.filter((g) => g.term.toLowerCase().includes(word.toLowerCase()));
  return {
    text: hits.length ? hits.map((h) => h.text).join("\n\n") : `No glossary term contains '${word}'.`,
    data: hits,
  };
}

// --------------------------------------------------------------------------
// q adr
// --------------------------------------------------------------------------
export function adrList(data: QueryData, all: boolean): Answer {
  const shown = data.adrs.filter((a) => all || !pack.isRetiredAdr(a));
  const hidden = data.adrs.length - shown.length;
  const text = [
    `Files: \`docs/adr/NNNN-*.md\`.${hidden ? ` Not listed: ${hidden} superseded, rejected or deprecated (\`--all\`).` : ""}`,
    "",
    ...(shown.length ? shown.map((a) => pack.adrLine(a, false)) : ["- no ADR"]),
  ];
  return { text: text.join("\n"), data: shown.map(({ file, title, status }) => ({ file, title, status })) };
}

export function adr(data: QueryData, number: string, full: boolean): Answer {
  const padded = number.replace(/^ADR[ -]?/i, "").padStart(4, "0");
  const doc = data.adrs.find((a) => pack.adrNumber(a.file) === padded);
  if (!doc) return unknown("ADR", number, data.adrs.map((a) => pack.adrNumber(a.file)), (k) => pack.adrLine(data.adrs.find((a) => pack.adrNumber(a.file) === k) as AdrDoc, false).slice(2));
  const head = [`# ${pack.adrNumber(doc.file)} ${doc.title}`, "", `Status: ${doc.status || "no status"} · \`${doc.path}\``, ""];
  if (full) return { text: [...head, doc.body.trim()].join("\n"), data: doc };
  const decision = pack.headingBlocks(doc.body, (title) => /^decision\b/i.test(title))[0]?.text.split("\n").slice(1).join("\n") ?? "";
  const first = pack.firstSentence(decision, 300);
  return {
    text: [...head, first ? `Decision: ${first}` : "No `## Decision` section.", "", "Full text: `--full`."].join("\n"),
    data: { file: doc.file, title: doc.title, status: doc.status, decision: first },
  };
}

// --------------------------------------------------------------------------
// q adr hygiene
// --------------------------------------------------------------------------
/** Two binding ADRs are about the same topic when one names the other this often … */
export const ADR_TOPIC_MENTIONS = 4;
/** … or their titles share this many words. */
export const ADR_TOPIC_WORDS = 3;
/** How many of the longest binding ADRs the head line names. */
export const ADR_LONGEST = 5;

interface TopicPair {
  a: string;
  b: string;
  mentions?: { from: string; to: string; count: number };
  words?: string[];
}

const hasStatus = (a: AdrDoc, status: string): boolean => a.status.toLowerCase().startsWith(status);
const adrWords = (a: AdrDoc): number => wordCount(a.body);
const adrRef = (a: AdrDoc) => ({ number: pack.adrNumber(a.file), title: a.title });
const adrName = (a: { number: string; title: string }): string => `${a.number} ${a.title}`;
const count = (n: number): string => n.toLocaleString("en-US");

const inSupersededFolder = (a: AdrDoc): boolean => a.path.startsWith("docs/adr/superseded/");

const historyHeadings = (body: string): string[] =>
  pack
    .headingBlocks(body, (title) => /\d{4}-\d{2}-\d{2}|^editorial changes$/i.test(title.trim()))
    .map((b) => b.text.split("\n")[0].replace(/^#+\s+/, "").trim());

/** Why the replacement a `superseded` ADR names does not hold, or null. A superseded target is a chain and fine. */
function brokenReason(doc: AdrDoc, byNumber: Map<string, AdrDoc>): string | null {
  const number = /\bADR-(\d{4})\b/i.exec(doc.status)?.[1];
  if (!number) return "no replacement named";
  const target = byNumber.get(number);
  if (!target) return `ADR-${number} does not exist`;
  return hasStatus(target, "proposed") || hasStatus(target, "rejected") ? `ADR-${number} is ${target.status}` : null;
}

const mentionsOf = (doc: AdrDoc, number: string): number =>
  [...doc.body.matchAll(/\bADR[- ]?(\d{4})\b/gi)].filter((m) => m[1] === number).length;

const titleWords = (title: string): Set<string> =>
  new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => [...w].length >= 4 && !/^\p{N}+$/u.test(w)));

/** What makes two ADRs candidates for the same topic, or null. */
function topicPair(first: AdrDoc, second: AdrDoc): TopicPair | null {
  const a = pack.adrNumber(first.file);
  const b = pack.adrNumber(second.file);
  const pair: TopicPair = { a, b };
  const forth = a === b ? 0 : mentionsOf(first, b);
  const back = a === b ? 0 : mentionsOf(second, a);
  if (Math.max(forth, back) >= ADR_TOPIC_MENTIONS) {
    pair.mentions = forth >= back ? { from: a, to: b, count: forth } : { from: b, to: a, count: back };
  }
  const other = titleWords(second.title);
  const words = [...titleWords(first.title)].filter((w) => other.has(w)).sort();
  if (words.length >= ADR_TOPIC_WORDS) pair.words = words;
  return pair.mentions || pair.words ? pair : null;
}

/** The connected components of the pairs, each in file order, the group with the smallest number first. */
function topicGroups(adrs: AdrDoc[]) {
  const group = adrs.map((_, i) => i);
  const pairs: { at: number; pair: TopicPair }[] = [];
  for (let i = 0; i < adrs.length; i += 1) {
    for (let j = i + 1; j < adrs.length; j += 1) {
      const pair = topicPair(adrs[i], adrs[j]);
      if (!pair) continue;
      pairs.push({ at: i, pair });
      const [keep, drop] = [group[i], group[j]].sort((x, y) => x - y);
      for (let k = 0; k < group.length; k += 1) if (group[k] === drop) group[k] = keep;
    }
  }
  return [...new Set(pairs.map(({ at }) => group[at]))]
    .sort((x, y) => x - y)
    .map((id) => ({
      members: adrs.filter((_, i) => group[i] === id).map(adrRef),
      pairs: pairs.filter(({ at }) => group[at] === id).map(({ pair }) => pair),
    }));
}

const pairLines = (p: TopicPair): string[] => [
  ...(p.mentions ? [`  - ${p.mentions.from} names ${p.mentions.to} ${count(p.mentions.count)} times`] : []),
  ...(p.words ? [`  - ${p.a} and ${p.b} share: ${p.words.join(", ")}`] : []),
];

/** What there is to tidy in the decision log. Candidates for a person, never a gate. */
export function adrHygiene(data: QueryData): Answer {
  const adrs = [...data.adrs].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const byNumber = new Map(adrs.map((a) => [pack.adrNumber(a.file), a]));
  const binding = adrs.filter((a) => hasStatus(a, "accepted"));
  const words = binding.reduce((sum, a) => sum + adrWords(a), 0);
  const longest = binding
    .map((a) => ({ ...adrRef(a), words: adrWords(a) }))
    .sort((a, b) => b.words - a.words)
    .slice(0, ADR_LONGEST);
  // No date sorts last: "~" is after every digit.
  const undecided = adrs
    .filter((a) => hasStatus(a, "proposed"))
    .sort((a, b) => ((a.date || "~") < (b.date || "~") ? -1 : (a.date || "~") > (b.date || "~") ? 1 : 0))
    .map((a) => ({ ...adrRef(a), date: a.date }));
  const changed = binding.map((a) => ({ ...adrRef(a), headings: historyHeadings(a.body) })).filter((a) => a.headings.length);
  const broken = adrs
    .filter((a) => hasStatus(a, "superseded"))
    .flatMap((a) => {
      const reason = brokenReason(a, byNumber);
      return reason ? [{ ...adrRef(a), status: a.status, reason }] : [];
    });
  const replaced = adrs
    .filter((a) => !inSupersededFolder(a) && ((hasStatus(a, "superseded") && !brokenReason(a, byNumber)) || hasStatus(a, "deprecated")))
    .map((a) => ({ ...adrRef(a), status: a.status }));
  const misplaced = adrs
    .filter((a) => inSupersededFolder(a) && !hasStatus(a, "superseded"))
    .map((a) => ({ ...adrRef(a), status: a.status }));
  const topics = topicGroups(binding);
  const out = { adrs: adrs.length, binding: binding.length, words, longest, undecided, changed, broken, replaced, misplaced, topics };
  if (!adrs.length) return { text: "# ADR hygiene\n\nNo ADR.", data: out };

  const named = longest.map((a) => `${adrName(a)} (${count(a.words)} words)`).join(", ");
  const text = [
    "# ADR hygiene",
    "",
    `${count(adrs.length)} ADRs, ${count(binding.length)} bind (${count(words)} words).${named ? ` Longest: ${named}` : ""}`,
  ];
  const section = (title: string, intro: string | null, lines: string[]): void => {
    if (lines.length) text.push("", `## ${title}`, "", ...(intro ? [intro, ""] : []), ...lines);
  };
  section(
    `Undecided (${count(undecided.length)})`,
    "`proposed` – only the user accepts or rejects.",
    undecided.map((a) => `- ${adrName(a)} – ${a.date ? `since ${a.date}` : "no date"}`),
  );
  section(
    `History in the text (${count(changed.length)})`,
    "An ADR says what holds today. Fold the note into the text – git keeps the history.",
    changed.map((a) => `- ${adrName(a)} – ${a.headings.map((h) => `"${h}"`).join(", ")}`),
  );
  section(`Broken replacements (${count(broken.length)})`, null, broken.map((a) => `- ${adrName(a)} – ${a.reason}`));
  section(
    `Replaced (${count(replaced.length)})`,
    "These bind nobody. Point the links at the ADR that holds, then delete the file.",
    replaced.map((a) => `- ${adrName(a)} – ${a.status}`),
  );
  section(
    `Misplaced (${count(misplaced.length)})`,
    "In `docs/adr/superseded/`, but not superseded.",
    misplaced.map((a) => `- ${adrName(a)} – ${a.status || "no status"}`),
  );
  section(
    `Same topic (${count(topics.length)} groups)`,
    "Candidates, not findings – read them before proposing anything.",
    topics.flatMap((t) => [`- ${t.members.map(adrName).join(" · ")}`, ...t.pairs.flatMap(pairLines)]),
  );
  if (!(undecided.length || changed.length || broken.length || replaced.length || misplaced.length || topics.length)) text.push("", "Nothing to tidy.");
  return { text: text.join("\n"), data: out };
}

// --------------------------------------------------------------------------
// q gaps
// --------------------------------------------------------------------------
const GAP_BEGIN = "<!-- kataster:gap-register:begin -->";
const GAP_END = "<!-- kataster:gap-register:end -->";
const cells = (row: string): string[] => row.replace(/^\||\|\s*$/g, "").split("|").map((c) => c.trim());

export function gaps(data: QueryData, bcId: string | null): Answer {
  const text = data.gapRegister.replaceAll("\r\n", "\n");
  const start = text.indexOf(GAP_BEGIN);
  const stop = text.indexOf(GAP_END);
  const inside = start !== -1 && stop > start;
  const block = inside ? text.slice(start + GAP_BEGIN.length, stop) : "";
  const outside = inside ? text.slice(0, start) + text.slice(stop + GAP_END.length) : text;
  const generated = block.split("\n").filter((l) => l.startsWith("|"));
  const header = generated.slice(0, 2);
  const rows = generated.slice(2).filter((l) => !/^\|\s*–\s*\|/.test(l));
  const manual = outside.split("\n").filter((l) => l.startsWith("|") && /^G-/i.test(cells(l)[0] ?? ""));

  let kept = rows;
  let matched = manual.map((l) => ({ row: l, byText: false }));
  if (bcId) {
    const idx = indexOf(data.model);
    const bc = resolve(idx, bcId);
    if (prefix(bc.id) !== "BC") throw new QueryError(`'${bc.id}' is a ${kindOf(bc.id)}, not a bounded context.`);
    const aggregateIds = members(data.model, idx, bc.id).filter((m) => prefix(m.id) === "AGG").map((m) => m.id);
    kept = rows.filter((l) => aggregateIds.some((a) => l.includes(`[${a}]`)));
    const needles = [bc.id, String(bc.name ?? ""), ...aggregateIds].filter(Boolean).map((n) => n.toLowerCase());
    matched = manual.filter((l) => needles.some((n) => l.toLowerCase().includes(n))).map((row) => ({ row, byText: true }));
  }
  const out: string[] = [];
  if (kept.length) out.push(...header, ...kept);
  else out.push(inside ? "No generated gap row for this scope." : "No gap register (`docs/domain/gap-register.md`).");
  if (matched.length) out.push("", "Manual gaps:", "", ...matched.map((m) => (m.byText ? `${m.row} *(matched by text)*` : m.row)));
  return { text: out.join("\n"), data: { generated: kept, manual: matched.map((m) => m.row) } };
}

// --------------------------------------------------------------------------
// q stories
// --------------------------------------------------------------------------
export interface StoryFilter {
  statuses: string[];
  feature: string | null;
  context: string | null;
  type: string | null;
}

const storyLine = (s: StoryRow): string => `${s.id} · ${s.status} · ${s.type} · ${s.title}`;
const FINISHED = new Set(["done", "superseded"]);

export function stories(data: QueryData, filter: StoryFilter): Answer {
  const idx = indexOf(data.model);
  const contextOfStory = (s: StoryRow): string | null => {
    if (s.context) return s.context;
    const agg = s.aggregate ? idx.get(s.aggregate) : undefined;
    return typeof agg?.context === "string" ? agg.context : null;
  };
  const scoped = data.stories
    .filter((s) => !filter.feature || s.feature === filter.feature)
    .filter((s) => !filter.context || contextOfStory(s) === filter.context)
    .filter((s) => !filter.type || s.type === filter.type)
    .sort((a, b) => a.id.localeCompare(b.id));
  const wanted = filter.statuses.length ? scoped.filter((s) => filter.statuses.includes(s.status)) : scoped.filter((s) => !FINISHED.has(s.status));
  const finished = filter.statuses.length ? 0 : scoped.length - wanted.length;
  const text = [
    ...(wanted.length ? wanted.map(storyLine) : ["No story matches."]),
    ...(finished ? ["", `${finished} done or superseded not listed (\`--status done\`).`] : []),
  ];
  return { text: text.join("\n"), data: { stories: wanted, notListed: finished } };
}

// --------------------------------------------------------------------------
// q feature
// --------------------------------------------------------------------------
/** Every feature the files know: a spec file or a story that names it. */
const featureSlugs = (data: QueryData): string[] =>
  [...new Set([...data.features.map((f) => f.slug), ...data.stories.map((s) => s.feature).filter((f): f is string => f !== null)])].sort();

/** The stories as the feature rules read them (`buildingStory`); the text is not needed for the order. */
const featureView = (data: QueryData): Map<string, FeatureStory> =>
  new Map(data.stories.map((s) => [s.id, { id: s.id, feature: s.feature, type: s.type, status: s.status, deps: s.deps, text: "" }]));

/**
 * One feature: goal, out of scope, every interaction with the story that builds it, all stories (`done` and
 * `superseded` included), the closing story and whether the feature is closed. A feature that only stories name is
 * answered without the texts. An unknown slug ends with the three nearest.
 */
export function feature(data: QueryData, slug: string): Answer {
  const slugs = featureSlugs(data);
  if (!slugs.includes(slug)) unknown("feature", slug, slugs, (k) => k);
  const file = data.features.find((f) => f.slug === slug) ?? null;
  const path = `docs/features/${slug}.md`;
  const members = data.stories.filter((s) => s.feature === slug).sort((a, b) => a.id.localeCompare(b.id));
  const closing = members.filter((s) => s.type === "feature-check" && s.status !== "superseded");
  const closed = closing.some((s) => s.status === "done");
  const view = featureView(data);

  const text: string[] = [`# Feature \`${slug}\`${file?.spec?.title ? ` – ${file.spec.title}` : ""}`, ""];
  text.push(file ? `Spec: \`${path}\`. ${closed ? "**Closed** – the closing story is done." : "Open."}` : `No spec file (\`${path}\`). ${closed ? "**Closed** – the closing story is done." : "Open."}`, "");
  const interactions = (file?.spec?.interactions ?? []).map((i) => {
    const b = buildingStory(i, slug, view);
    return { ...i, building: b.ok ? b.id : null, ordered: b.ok };
  });
  if (file?.spec) {
    text.push("## Goal", "", file.spec.goal, "", "## Out of scope", "", file.spec.outOfScope, "", "## Interactions", "");
    if (!interactions.length) text.push("None.");
    for (const i of interactions) {
      text.push(`- ${i.stories.join(", ")} · ${i.rule ?? "temporary"} – ${i.text}`);
      text.push(`  ${!i.ordered ? "Order not settled." : i.rule === null ? `Temporary until ${i.building} is done.` : `Built and tested by ${i.building}.`}`);
    }
    text.push("");
  } else if (file) {
    text.push(`\`${path}\` cannot be read – run the spec linter`, "");
  }
  if (file?.spec && file.errors.length) text.push(`\`${path}\` has errors – an interaction may be missing here; run the spec linter`, "");
  if (file && !file.spec) text.push(...file.errors.map((e) => `- ${e}`), "");
  text.push("## Stories", "", ...(members.length ? members.map(storyLine) : ["None."]), "");
  text.push(`Closing story: ${closing.length ? closing.map((s) => `${s.id} (${s.status})`).join(", ") : "none"}.`);
  return {
    text: text.join("\n"),
    data: {
      slug,
      title: file?.spec?.title ?? null,
      file: file ? path : null,
      goal: file?.spec?.goal ?? null,
      outOfScope: file?.spec?.outOfScope ?? null,
      interactions,
      errors: file?.errors ?? [],
      stories: members,
      closingStories: closing.map((s) => s.id),
      closed,
    },
  };
}

// --------------------------------------------------------------------------
// q conventions
// --------------------------------------------------------------------------
function conventionHeadings(text: string): { level: number; title: string }[] {
  return pack
    .headingBlocks(text, () => true)
    .map((b) => ({ level: b.level, title: b.text.split("\n")[0].replace(/^#+\s+/, "").trim() }));
}

export function conventions(data: QueryData, section: string | null): Answer {
  const headings = conventionHeadings(data.conventions);
  if (!section) {
    return {
      text: headings.length ? headings.map((h) => `${"  ".repeat(h.level - 2)}- ${h.title}`).join("\n") : "No conventions file (`docs/engineering/conventions.md`).",
      data: headings.map((h) => h.title),
    };
  }
  const want = section.toLowerCase();
  const exact = pack.headingBlocks(data.conventions, (t) => t.toLowerCase() === want);
  const found = exact.length ? exact : pack.headingBlocks(data.conventions, (t) => t.toLowerCase().includes(want));
  const texts = found.map((b) => b.text).filter((t, i, all) => !all.some((o, j) => j !== i && o !== t && o.includes(t)));
  if (!texts.length) throw new QueryError(`No section '${section}' in the conventions. Sections: ${headings.map((h) => h.title).join("; ")}.`);
  return { text: texts.join("\n\n"), data: texts };
}

// --------------------------------------------------------------------------
// q find
// --------------------------------------------------------------------------
export interface FindRow {
  id: string;
  name: string;
  field: string;
  hits: number;
}

const FIND_FIELDS = ["name", "description", "question", "resolution", "purpose", "rules", "invariants", "data", "fields", "evidence"];
const FIND_LIMIT = 40;

/** The words of a search: lower case, at least three letters, no duplicates. */
export function searchWords(input: string): string[] {
  return [...new Set(input.toLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter((w) => w.length >= 3))];
}

const textOf = (v: unknown): string => (Array.isArray(v) ? v.join(" ") : typeof v === "string" ? v : "");

export function findRows(data: QueryData, words: string[]): FindRow[] {
  const rows: FindRow[] = [];
  const score = (fields: [string, string][]): { hits: number; field: string } | null => {
    const joined = fields.map(([, v]) => v).join(" ").toLowerCase();
    const hits = words.filter((w) => joined.includes(w)).length;
    if (!hits) return null;
    const best = fields
      .map(([name, value]) => ({ name, n: words.filter((w) => value.toLowerCase().includes(w)).length }))
      .sort((a, b) => b.n - a.n)[0];
    return { hits, field: best.name };
  };
  for (const key of MODEL_KEYS) {
    for (const item of items(data.model, key)) {
      const found = score(FIND_FIELDS.map((f): [string, string] => [f, textOf(item[f])]).filter(([, v]) => v));
      if (found) rows.push({ id: item.id, name: nameOf(item), field: found.field, hits: found.hits });
    }
  }
  for (const s of data.stories) {
    const found = score([["title", s.title]]);
    if (found) rows.push({ id: s.id, name: s.title, field: "title", hits: found.hits });
  }
  for (const g of data.glossary) {
    const found = score([["term", g.term]]);
    if (found) rows.push({ id: "glossary", name: g.term, field: "term", hits: found.hits });
  }
  for (const a of data.adrs) {
    const found = score([["title", a.title]]);
    if (found) rows.push({ id: `ADR-${pack.adrNumber(a.file)}`, name: a.title, field: "title", hits: found.hits });
  }
  return rows.sort((a, b) => b.hits - a.hits || a.id.localeCompare(b.id) || a.name.localeCompare(b.name));
}

const findLine = (r: FindRow): string => `- ${r.id} – ${r.name} – ${r.field}`;

function findText(rows: FindRow[]): string[] {
  const shown = rows.slice(0, FIND_LIMIT);
  return [...shown.map(findLine), ...(rows.length > shown.length ? [`… ${rows.length - shown.length} more – narrow the words.`] : [])];
}

export function find(data: QueryData, input: string): Answer {
  const words = searchWords(input);
  if (!words.length) throw new QueryError("`q find` needs at least one word of three letters or more.");
  const rows = findRows(data, words);
  return { text: rows.length ? findText(rows).join("\n") : `Nothing matches ${words.map((w) => `'${w}'`).join(", ")}.`, data: rows };
}

// --------------------------------------------------------------------------
// q feature-pack
// --------------------------------------------------------------------------
export interface FeaturePackOptions {
  feature: string | null;
  contexts: string[];
  find: string | null;
}

/** The contexts a feature pack opens when the matches choose them; more are named in one line each. */
export const FEATURE_PACK_CONTEXTS = 3;

export const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

export function featurePack(data: QueryData, options: FeaturePackOptions): Answer {
  const idx = indexOf(data.model);
  const words = options.find ? searchWords(options.find) : [];
  const rows = words.length ? findRows(data, words) : [];

  // Contexts: the ones asked for (all of them), else the best of those the matches point to – by the hits they carry.
  const scored = new Map<string, number>();
  const credit = (c: string, hits: number): void => void scored.set(c, (scored.get(c) ?? 0) + hits);
  for (const c of options.contexts) scored.set(resolve(idx, c).id, Number.POSITIVE_INFINITY);
  if (!options.contexts.length) {
    // A policy or a read model reaches over contexts: it counts only when nothing with a context of its own matched.
    const spanning = new Set(["POL", "RM"]);
    for (const pass of [false, true]) {
      if (scored.size) break;
      for (const r of rows) {
        const item = idx.get(r.id);
        if (item && spanning.has(prefix(r.id)) === pass) for (const c of contextsOf(item, idx)) credit(c, r.hits);
        const story = data.stories.find((x) => x.id === r.id);
        if (story && !pass && story.context) credit(story.context, r.hits);
      }
    }
    // A word in the name of a context (or of its aggregate) says more than the same word somewhere in a description.
    if (scored.size) {
      for (const item of [...items(data.model, "bounded_contexts"), ...items(data.model, "aggregates")]) {
        if (words.some((w) => nameOf(item).toLowerCase().includes(w))) for (const c of contextsOf(item, idx)) credit(c, prefix(item.id) === "BC" ? 3 : 1);
      }
    }
    for (const s of data.stories.filter((x) => options.feature && x.feature === options.feature)) {
      const c = s.context ?? (s.aggregate ? idx.get(s.aggregate)?.context : null);
      if (typeof c === "string") credit(c, 1);
    }
  }
  const ranked = [...scored.keys()]
    .filter((c) => prefix(c) === "BC" && idx.has(c))
    .sort((a, b) => (scored.get(b) ?? 0) - (scored.get(a) ?? 0) || a.localeCompare(b));
  const known = options.contexts.length ? ranked : ranked.slice(0, FEATURE_PACK_CONTEXTS);
  const others = options.contexts.length ? [] : ranked.slice(FEATURE_PACK_CONTEXTS);

  const text: string[] = [`# Feature pack${options.feature ? ` – feature ${options.feature}` : ""}${options.find ? ` – find "${options.find}"` : ""}`, ""];
  const out: Record<string, unknown> = { matches: rows };
  if (options.find) text.push("## Matches", "", ...(rows.length ? findText(rows) : [`Nothing matches ${words.map((w) => `'${w}'`).join(", ")}.`]), "");
  const perContext: unknown[] = [];
  for (const bc of known) {
    const ctx = context(data, bc);
    text.push(pack.setHeadingLevel(ctx.text, 2), "");
    const gap = gaps(data, bc);
    text.push(`### Gaps of ${bc}`, "", gap.text, "");
    const st = stories(data, { statuses: [], feature: null, context: bc, type: null });
    text.push(`### Stories of ${bc}`, "", st.text, "");
    perContext.push({ context: ctx.data, gaps: gap.data, stories: st.data });
  }
  if (others.length) {
    text.push(
      "## Other contexts with matches",
      "",
      ...others.slice(0, 10).map((c) => `- ${refLine(idx, c)} – \`q context ${c}\``),
      ...(others.length > 10 ? [`… ${others.length - 10} more – \`q find\` with fewer words.`] : []),
      "",
    );
  }
  if (!known.length) text.push("## Contexts", "", "No context matched. The model has none for these words – start with `q find` or the glossary.", "");
  out.contexts = perContext;
  out.otherContexts = others;
  if (options.feature) {
    // A feature nothing names yet is no error here: /feature asks about new features too.
    const known = featureSlugs(data).includes(options.feature);
    const answer = known ? feature(data, options.feature) : null;
    const st = stories(data, { statuses: [], feature: options.feature, context: null, type: null });
    text.push(answer ? pack.setHeadingLevel(answer.text, 2) : `## Feature \`${options.feature}\`\n\n${st.text}`, "");
    out.feature = answer ? answer.data : st.data;
  }
  const adrs = adrList(data, false);
  text.push("## ADRs", "", adrs.text, "");
  out.adrs = adrs.data;

  const entries = words.length ? data.glossary.filter((g) => words.some((w) => g.term.toLowerCase().includes(w) || w.includes(g.term.toLowerCase()))) : [];
  if (entries.length) text.push("## Glossary (terms in the words)", "", ...entries.flatMap((g) => [g.text, ""]));
  out.glossary = entries;
  const research = data.research.filter((r) => words.some((w) => r.question.toLowerCase().includes(w) || r.topic.toLowerCase().includes(w)));
  if (research.length) {
    text.push("## Research", "", ...research.map((r) => `- \`${r.file}\` – ${r.question || r.topic}${r.expires ? ` (expires ${r.expires})` : ""}`), "");
  }
  out.research = research;
  const body = text.join("\n").trimEnd();
  const words_ = wordCount(body);
  out.words = words_;
  return { text: `${body}\n\n_${words_} words_`, data: out };
}
