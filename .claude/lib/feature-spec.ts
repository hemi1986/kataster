/**
 * The feature spec: `docs/features/<slug>.md` – the goal, the limit and the interactions between the stories of one
 * feature. Pure: no file access, and no import of `discovery.ts` or `engineering.ts` – the callers read the files and
 * hand over what is in them (`featureCheck` in `discovery.ts`). Design: `docs/plans/feature-spec.md`.
 *
 *   parseFeature       – the grammar (rule E1, E2, the word limit)
 *   checkFeature       – the rules against the stories and the model (E3 to E9, P1 to P4), `closed` for 3.4
 *   buildingStory      – the order of the stories of one interaction (3.3)
 *   lateStories        – E9, also on its own: a story that is added after the closing story has started
 */

export const MAX_FEATURE_WORDS = 800;

/** The type of the closing story (`FEATURE_CHECK` in `discovery.ts`, which this file must not import). */
const FEATURE_CHECK = "feature-check";
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEADINGS = ["Goal", "Out of scope", "Interactions"] as const;
const STORY_ID = /^ST-\d{3,}$/;
const RULE_ID = /^(?:AGG|CMD|EVT|POL|RM|HS)-[A-Za-z0-9]+$/;
/** A line of a scenario: they belong to a story (E2). */
const SCENARIO_LINE = /^\s*(?:[-*]\s+)?(?:Scenario Outline:|Scenario:|Example:|Given |When |Then )/;
/** `ST-041, ST-044 · HS-12 – text`; the dash may be ` - `. */
const INTERACTION = /^(ST-\S+(?:\s*,\s*ST-\S+)*)\s*·\s*(\S+)\s+(?:–|-)\s+(\S.*)$/;

/** rule null = `temporary`. */
export interface Interaction { stories: string[]; rule: string | null; text: string; line: number }
export interface FeatureSpec { slug: string; title: string; goal: string; outOfScope: string; interactions: Interaction[] }

/** True for a slug that may be a file name in `docs/features/`. */
export const isSlug = (slug: string): boolean => SLUG.test(slug);

const unquote = (value: string): string => {
  const v = value.trim();
  return v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0] ? v.slice(1, -1).trim() : v;
};

/**
 * `slug` is the file name without `.md`. The spec is null when an error leaves nothing to check: a missing frontmatter
 * or a missing, unknown or misplaced heading. Every other error leaves the spec with what could be read, so one run
 * names all of them.
 */
export function parseFeature(slug: string, text: string): { spec: FeatureSpec | null; errors: string[] } {
  const errors: string[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let broken = false;
  if (!SLUG.test(slug)) errors.push(`the file name '${slug}.md' must be lowercase kebab-case`);

  // ---- frontmatter: exactly `feature` and `title` ----
  let start = 0;
  let title = "";
  if (lines[0]?.trim() !== "---") {
    errors.push("frontmatter is missing (file must start with '---')");
    broken = true;
  } else {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end === -1) {
      errors.push("frontmatter is not closed with '---'");
      broken = true;
    } else {
      const seen = new Map<string, string>();
      for (let i = 1; i < end; i++) {
        const line = lines[i];
        if (!line.trim() || line.trim().startsWith("#")) continue;
        const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
        if (!m) {
          errors.push(`line ${i + 1}: frontmatter line '${line.trim()}' is not 'key: value'`);
        } else if (seen.has(m[1])) {
          errors.push(`line ${i + 1}: frontmatter key '${m[1]}' is given twice`);
        } else if (m[1] !== "feature" && m[1] !== "title") {
          errors.push(`line ${i + 1}: frontmatter key '${m[1]}' is not allowed (only 'feature' and 'title')`);
        } else {
          seen.set(m[1], unquote(m[2]));
        }
      }
      if (!seen.get("feature")) errors.push("frontmatter 'feature' is missing");
      else if (seen.get("feature") !== slug) errors.push(`frontmatter 'feature: ${seen.get("feature")}' must equal the file name '${slug}'`);
      title = seen.get("title") ?? "";
      if (!title) errors.push("frontmatter 'title' is missing or empty");
      start = end + 1;
    }
  }

  // ---- the three sections, in this order ----
  const body = new Map<string, { line: number; text: string }[]>();
  let current: string | null = null;
  let next = 0;
  const unknown: string[] = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (SCENARIO_LINE.test(line)) errors.push(`line ${i + 1}: scenarios belong to a story, not to the feature spec`);
    const h = /^##(?!#)\s*(.*?)\s*$/.exec(line);
    if (h) {
      const name = h[1];
      const at = HEADINGS.indexOf(name as (typeof HEADINGS)[number]);
      if (at === -1) {
        errors.push(`line ${i + 1}: heading '## ${name}' is not allowed (only ${HEADINGS.map((x) => `'## ${x}'`).join(", ")})`);
        unknown.push(name);
        current = null;
      } else if (body.has(name)) {
        errors.push(`line ${i + 1}: heading '## ${name}' is given twice`);
        broken = true;
        current = null;
      } else {
        if (at !== next) {
          errors.push(`line ${i + 1}: heading '## ${name}' is out of order (${HEADINGS.join(", ")})`);
          broken = true;
        }
        next = at + 1;
        body.set(name, []);
        current = name;
      }
    } else if (line.trim()) {
      if (current !== null) body.get(current)!.push({ line: i + 1, text: line });
      else if (!unknown.length && body.size === 0) errors.push(`line ${i + 1}: text before the first heading`);
    }
  }
  for (const name of HEADINGS) {
    if (!body.has(name)) {
      errors.push(`heading '## ${name}' is missing`);
      broken = true;
    }
  }
  if (unknown.length) broken = true;

  // ---- the words of the whole file ----
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words > MAX_FEATURE_WORDS) errors.push(`${words} words – at most ${MAX_FEATURE_WORDS} (a spec holds only what exists nowhere else)`);

  if (broken) return { spec: null, errors };

  const join = (name: string): string => body.get(name)!.map((l) => l.text.trim()).join("\n");
  const goal = join("Goal");
  const outOfScope = join("Out of scope");
  if (!goal) errors.push("'## Goal' is empty");
  if (!outOfScope) errors.push("'## Out of scope' is empty – write '- none' when there is nothing to say");

  // ---- interactions ----
  const interactions: Interaction[] = [];
  const rows = body.get("Interactions")!;
  const none = rows.length === 1 && /^[-*]\s+none\s*$/i.test(rows[0].text);
  if (!rows.length) errors.push("'## Interactions' is empty – write '- none' when there is nothing to say");
  interface Item { head: string; line: number; text: string }
  let last: Item | null = null;
  const items: Item[] = [];
  if (!none) {
    for (const row of rows) {
      const item = /^[-*]\s+(.*)$/.exec(row.text);
      if (item) {
        last = { head: item[1].trim(), line: row.line, text: "" };
        items.push(last);
      } else if (/^\s/.test(row.text) && last) {
        last.text = `${last.text} ${row.text.trim()}`.trim();
      } else {
        errors.push(`line ${row.line}: an interaction is a list item '- ST-NNN, ST-NNN · <rule> – <text>'`);
      }
    }
  }
  for (const it of items) {
    if (/^none$/i.test(it.head)) {
      errors.push(`line ${it.line}: '- none' cannot stand next to interactions`);
      continue;
    }
    const m = INTERACTION.exec(it.head);
    if (!m) {
      errors.push(`line ${it.line}: not an interaction – write '- ST-NNN, ST-NNN · <rule ID or temporary> – <text>'`);
      continue;
    }
    const ids = m[1].split(",").map((s) => s.trim());
    const bad = ids.filter((s) => !STORY_ID.test(s));
    if (bad.length) {
      errors.push(`line ${it.line}: '${bad.join("', '")}' is not a story ID (ST-NNN)`);
      continue;
    }
    if (new Set(ids).size !== ids.length || ids.length < 2) {
      errors.push(`line ${it.line}: an interaction names two or more different stories`);
      continue;
    }
    const rule = m[2];
    if (rule !== "temporary" && !RULE_ID.test(rule)) {
      errors.push(`line ${it.line}: '${rule}' is neither a rule ID (AGG, CMD, EVT, POL, RM or HS) nor 'temporary'`);
      continue;
    }
    interactions.push({ stories: ids, rule: rule === "temporary" ? null : rule, text: `${m[3].trim()} ${it.text}`.trim(), line: it.line });
  }
  return { spec: { slug, title, goal, outOfScope, interactions }, errors };
}

// --------------------------------------------------------------------------
// The rules
// --------------------------------------------------------------------------
export interface FeatureStory {
  id: string;
  feature: string | null;
  type: string;
  status: string;
  /** From `dependenciesOf`. */
  deps: string[];
  /** The whole file, for P3. */
  text: string;
}
/** Rule IDs of the model; `open` is true for a hotspot that is not resolved. */
export type Rules = Map<string, { open: boolean }>;
/** `story`: the story a finding belongs to (E9); without it, it belongs to the spec. */
export interface Finding { message: string; story?: string }
export interface FeatureCheck { errors: Finding[]; pending: Finding[]; closed: boolean }

const isOpen = (s: FeatureStory): boolean => s.status !== "done" && s.status !== "superseded";
const byId = (a: FeatureStory, b: FeatureStory): number => a.id.localeCompare(b.id);
const closingOf = (slug: string, stories: Map<string, FeatureStory>): FeatureStory[] =>
  [...stories.values()].filter((s) => s.feature === slug && s.type === FEATURE_CHECK && s.status !== "superseded").sort(byId);

/** E9: the closing story has started, and another story of the feature is still open. Reported on the late story. */
export function lateStories(slug: string, stories: Map<string, FeatureStory>): Finding[] {
  const started = closingOf(slug, stories).filter((s) => s.status === "in-progress" || s.status === "done");
  if (!started.length) return [];
  const out: Finding[] = [];
  for (const s of [...stories.values()].filter((o) => o.feature === slug && isOpen(o)).sort(byId)) {
    const by = started.find((c) => c.id !== s.id);
    if (by) out.push({ story: s.id, message: `the feature is closed – this story belongs to a new feature (${by.id}, its closing story, is ${by.status})` });
  }
  return out;
}

/** The stories of an interaction that take part in the order: stories of the feature, neither superseded nor closing. */
function ordered(i: Interaction, slug: string, stories: Map<string, FeatureStory>): FeatureStory[] {
  return i.stories
    .map((id) => stories.get(id))
    .filter((s): s is FeatureStory => !!s && s.feature === slug && s.status !== "superseded" && s.type !== FEATURE_CHECK);
}

/**
 * 3.3: the building story of an interaction – the one that reaches all the others – or the pairs without an order.
 * Outside stories are `done` and come first; a story that fails E3 or E5 is left out, so one mistake gives one
 * message. With nothing to order (or a cycle, which the cycle check reports) the result is `ok: false` and no pairs.
 */
export function buildingStory(i: Interaction, slug: string, stories: Map<string, FeatureStory>):
  { ok: true; id: string } | { ok: false; unordered: [string, string][] } {
  const rest = ordered(i, slug, stories).map((s) => s.id);
  if (rest.length === 1) return { ok: true, id: rest[0] };
  const reach = new Map<string, Set<string>>();
  const reached = (from: string): Set<string> => {
    const known = reach.get(from);
    if (known) return known;
    const seen = new Set<string>();
    const queue = [...(stories.get(from)?.deps ?? [])];
    while (queue.length) {
      const id = queue.pop()!;
      const s = stories.get(id);
      if (seen.has(id) || !s || s.type === FEATURE_CHECK) continue;
      seen.add(id);
      queue.push(...s.deps);
    }
    reach.set(from, seen);
    return seen;
  };
  const unordered: [string, string][] = [];
  for (let a = 0; a < rest.length; a++) {
    for (let b = a + 1; b < rest.length; b++) {
      if (!reached(rest[a]).has(rest[b]) && !reached(rest[b]).has(rest[a])) unordered.push([rest[a], rest[b]].sort() as [string, string]);
    }
  }
  if (unordered.length) return { ok: false, unordered };
  const first = rest.find((id) => rest.every((o) => o === id || reached(id).has(o)));
  return first ? { ok: true, id: first } : { ok: false, unordered: [] };
}

const mentions = (text: string, id: string): boolean =>
  new RegExp(`(?<![A-Za-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`).test(text);

/**
 * The rules of sections 3.1 to 3.4 for one spec. `errors` always count; `pending` are warnings while every story of
 * the feature is in `draft` or `review` and errors afterwards – the caller decides (`validateStories`), and the change
 * to `ready-for-human-review` or `ready` is refused for both. `rules` is null when the model cannot be read (E7 and P4
 * are skipped). A closed feature (the closing story is `done`) only has E9.
 */
export function checkFeature(spec: FeatureSpec, stories: Map<string, FeatureStory>, rules: Rules | null): FeatureCheck {
  const slug = spec.slug;
  const closing = closingOf(slug, stories);
  const late = lateStories(slug, stories);
  if (closing.some((s) => s.status === "done")) return { errors: late, pending: [], closed: true };

  const errors: Finding[] = [...late];
  const pending: Finding[] = [];
  if (closing.length > 1) errors.push({ message: `more than one closing story (type: feature-check): ${closing.map((s) => s.id).join(", ")} – supersede all but one` });
  if (!closing.length) pending.push({ message: "the feature has no closing story (type: feature-check)" });

  for (const i of spec.interactions) {
    const at = `line ${i.line}`;
    let own = 0;
    for (const id of i.stories) {
      const s = stories.get(id);
      if (!s) errors.push({ message: `${at}: ${id} does not exist` });
      else if (s.status === "superseded") errors.push({ message: `${at}: ${id} is superseded – name its replacement` });
      else if (s.type === FEATURE_CHECK) errors.push({ message: `${at}: ${id} is a closing story – an interaction names no feature-check story` });
      else if (s.feature === slug) own++;
      else if (s.status !== "done") errors.push({ message: `${at}: ${id} belongs to ${s.feature ? `the feature '${s.feature}'` : "no feature"} and is not done` });
    }
    if (!i.stories.some((id) => stories.get(id)?.feature === slug)) errors.push({ message: `${at}: no story of the feature '${slug}' is named` });
    const rule = i.rule;
    if (rule !== null && rules !== null) {
      const known = rules.get(rule);
      if (!known) errors.push({ message: `${at}: ${rule} does not exist in docs/domain/events.yaml` });
      else if (known.open) pending.push({ message: `${at}: settle ${rule} first – the interaction rests on an open hotspot` });
    }
    if (own === 0) continue;
    const building = buildingStory(i, slug, stories);
    const label = rule ?? "temporary";
    if (!building.ok) {
      for (const [a, b] of building.unordered) pending.push({ message: `${at}: ${a} and ${b} interact (${label}): one must depend on the other` });
    } else if (rule !== null && stories.get(building.id)!.status !== "done" && !mentions(stories.get(building.id)!.text, rule)) {
      pending.push({ message: `${at}: ${building.id} builds the interaction (${label}) but its file does not name ${rule} – put it in its Context and give it a scenario` });
    }
  }
  return { errors, pending, closed: false };
}
