/**
 * The questions of an adopt marathon: the store, the document a person answers, the way back and what an answer sets
 * in motion.
 *
 * The store (`docs/domain/adoption/questions-<run>.json`) is the source; the Markdown document is rendered from it
 * and is the only place answers are typed. The parser reads two things from the document: the question ID in a heading
 * and the text after `**Answer:**` – everything else is regenerated on the next render.
 *
 * Pure functions: the store, the event model, the glossary entries, the ADRs and the time come in. Nothing here reads
 * a file or a clock, and no function changes what it was given.
 */
import { schemaErrors } from "./json-schema.ts";
import type { AdoptionPlan } from "./adopt-marathon.ts";
import { adrNumber, glossaryEntries, isOpenHotspot, usedGlossaryEntries, type AdrInfo } from "./pack.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>;

/** In the order Phase 4 of `/adopt` asks them. */
export const QUESTION_KINDS = [
  "term", "boundary", "lifecycle", "invariant", "missing-behaviour", "architecture", "tooling", "shared-library", "intent",
] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

/** Kinds that are about the model: each has a hotspot in `events.yaml`. */
const HOTSPOT_KINDS: ReadonlySet<QuestionKind> = new Set(["boundary", "lifecycle", "invariant", "missing-behaviour"]);

export interface Elements {
  ids: string[];
  terms: string[];
}

export interface Evidence {
  ref: string;
  note?: string;
}

export interface Option {
  key: string;
  answer: string;
  consequence: string;
  keepsDraft: boolean;
  /** "Still unclear": applying it closes the question and leaves its hotspot open. Only on a hotspot question. */
  keepsOpen?: boolean;
}

export interface Anchor {
  hotspot?: string;
  term?: string;
  adr?: string;
}

export interface Answer {
  form: "accept" | "option" | "free" | "talk";
  option?: string;
  /** As typed. */
  text: string;
  at: string;
}

export interface SliceRecord {
  slug: string;
  kind: "package" | "cluster" | "repository";
  /** Package path, cluster name or ".". */
  target: string;
  library?: string;
  /** Size of the scope, for the document. */
  files?: number;
  layers?: string[];
  status: "drafted" | "adopted";
  /** The commit the draft stands on; the next one is its `adopt <slug>: draft`, which the store is part of. */
  commit: string;
  drafted: { ids: string[]; terms: string[]; adrs: string[]; docs: string[] };
  reused: Elements;
  /** Q- IDs. */
  builtOn: string[];
  /** `skipped`: its revision was set aside in that pass of the answers; the mark stays until a revision is merged. */
  revise: ({ because: string[]; skipped?: { pass: number; reason: string } } & Elements) | null;
  revisions: number;
  /** What the code does wrong or untidily and no answer changes in a document – listed, never asked. */
  findings?: Finding[];
}

/** One finding of a drafter: where, and what is wrong there. */
export interface Finding {
  ref: string;
  note: string;
}

export interface Question {
  id: string;
  slice: string;
  kind: QuestionKind;
  question: string;
  evidence: Evidence[];
  options: Option[];
  recommended: string;
  affects: Elements;
  anchor: Anchor;
  after: string[];
  answer: Answer | null;
  applied: { at: string; commit: string | null; changed: Elements } | null;
  /** Q- IDs whose answer moved its basis. */
  recheck?: string[];
  withdrawn?: { at: string; reason: string };
  /** Asked after the drafting run – by a revision or in the live round: the user has not met it in the document yet. */
  added?: "revision" | "live";
}

export interface QuestionStore {
  version: 1;
  run: string;
  branch: string;
  base: string;
  slices: Record<string, SliceRecord>;
  questions: Question[];
}

/** A question as the drafter hands it in: `key` is local to the report, `after` names local keys or Q- IDs. */
export interface ReportQuestion {
  key: string;
  kind: QuestionKind;
  question: string;
  evidence: Evidence[];
  options: Option[];
  recommended: string;
  affects: Elements;
  anchor: Anchor;
  after: string[];
}

export interface DrafterReport {
  slice: string;
  mode: "draft" | "revise";
  /** A `blocked` report has nothing to merge. */
  result?: "drafted" | "blocked";
  /** In a revision: Q- IDs it made moot. */
  withdrawn?: string[];
  questions: ReportQuestion[];
  findings?: Finding[];
}

/** What is known about a slice without asking the drafter: from the plan, the diff and git – and when it is merged. */
export type SliceFacts = Omit<SliceRecord, "slug" | "status" | "revise" | "revisions" | "findings"> & { at: string };

// --------------------------------------------------------------------------
// The store
// --------------------------------------------------------------------------
const text = { type: "string", minLength: 1 };
const strings = { type: "array", items: { type: "string" } };
const closed = (required: string[], properties: Obj): Obj => ({ type: "object", additionalProperties: false, required, properties });
const elements = closed(["ids", "terms"], { ids: strings, terms: strings });
const nullable = (schema: Obj): Obj => ({ ...schema, type: ["object", "null"] });
const questionId = { type: "string", pattern: "^Q-[0-9]{3,}$" };

const questionFields: Obj = {
  kind: { enum: [...QUESTION_KINDS] },
  question: text,
  evidence: { type: "array", minItems: 1, items: closed(["ref"], { ref: text, note: { type: "string" } }) },
  options: {
    type: "array",
    minItems: 2,
    items: closed(["key", "answer", "consequence", "keepsDraft"], {
      key: { type: "string", pattern: "^[A-Z]$" },
      answer: text,
      consequence: text,
      keepsDraft: { type: "boolean" },
      keepsOpen: { type: "boolean" },
    }),
  },
  recommended: { type: "string", pattern: "^[A-Z]$" },
  affects: elements,
  anchor: closed([], { hotspot: { type: "string", pattern: "^HS-[0-9]+$" }, term: text, adr: { type: "string", pattern: "^[0-9]{4}$" } }),
  after: strings,
};

const STORE_SCHEMA: Obj = closed(["version", "run", "branch", "base", "slices", "questions"], {
  version: { const: 1 },
  run: text,
  branch: text,
  base: text,
  slices: { type: "object" },
  questions: {
    type: "array",
    items: closed(["id", "slice", ...Object.keys(questionFields), "answer", "applied"], {
      id: questionId,
      slice: text,
      ...questionFields,
      answer: nullable(closed(["form", "text", "at"], { form: { enum: ["accept", "option", "free", "talk"] }, option: text, text, at: text })),
      applied: nullable(closed(["at", "commit", "changed"], { at: text, commit: { type: ["string", "null"] }, changed: elements })),
      recheck: { type: "array", items: questionId },
      withdrawn: closed(["at", "reason"], { at: text, reason: text }),
      added: { enum: ["revision", "live"] },
    }),
  },
});

const SLICE_SCHEMA: Obj = closed(["slug", "kind", "target", "status", "commit", "drafted", "reused", "builtOn", "revise", "revisions"], {
  slug: text,
  kind: { enum: ["package", "cluster", "repository"] },
  target: text,
  library: text,
  files: { type: "integer", minimum: 0 },
  layers: strings,
  status: { enum: ["drafted", "adopted"] },
  commit: { type: "string" },
  drafted: closed(["ids", "terms", "adrs", "docs"], { ids: strings, terms: strings, adrs: strings, docs: strings }),
  reused: elements,
  builtOn: { type: "array", items: questionId },
  revise: nullable(closed(["because", "ids", "terms"], {
    because: strings,
    ids: strings,
    terms: strings,
    skipped: closed(["pass", "reason"], { pass: { type: "integer", minimum: 0 }, reason: text }),
  })),
  revisions: { type: "integer", minimum: 0 },
  findings: { type: "array", items: closed(["ref", "note"], { ref: text, note: text }) },
});

/**
 * Options of one question: unique letters, one recommendation, only that one keeps the draft, and only a question on
 * a hotspot may leave it open.
 */
function optionErrors(where: string, question: { options: Option[]; recommended: string; anchor: Anchor }): string[] {
  const keys = question.options.map((option) => option.key);
  const errors: string[] = [];
  if (new Set(keys).size !== keys.length) errors.push(`${where}: two options have the same letter`);
  if (!keys.includes(question.recommended)) errors.push(`${where}: recommended '${question.recommended}' is no option`);
  const keeps = question.options.filter((option) => option.keepsDraft).map((option) => option.key);
  if (keeps.length !== 1 || keeps[0] !== question.recommended) {
    errors.push(`${where}: exactly the recommended option keeps the draft (keepsDraft)`);
  }
  if (!question.anchor.hotspot && question.options.some((option) => option.keepsOpen)) {
    errors.push(`${where}: only a question on a hotspot has an option that leaves it open (keepsOpen)`);
  }
  return errors;
}

/** Every way `raw` is not a question store; empty when it is one. */
export function storeErrors(raw: unknown): string[] {
  const errors = schemaErrors(raw, STORE_SCHEMA);
  if (errors.length) return errors;
  const store = raw as QuestionStore;
  for (const [slug, record] of Object.entries(store.slices)) {
    errors.push(...schemaErrors(record, SLICE_SCHEMA).map((error) => `slices/${slug}: ${error}`));
    if ((record as Obj)?.slug !== slug) errors.push(`slices/${slug}: slug does not match its key`);
  }
  if (errors.length) return errors;

  const ids = new Set(store.questions.map((question) => question.id));
  const seen = new Set<string>();
  for (const question of store.questions) {
    if (seen.has(question.id)) errors.push(`${question.id}: two questions have this ID`);
    seen.add(question.id);
    if (!store.slices[question.slice]) errors.push(`${question.id}: unknown slice '${question.slice}'`);
    errors.push(...optionErrors(question.id, question));
    for (const other of question.after) {
      if (other === question.id || !ids.has(other)) errors.push(`${question.id}: after '${other}' is no other question`);
    }
  }
  for (const [slug, record] of Object.entries(store.slices)) {
    for (const id of record.builtOn) if (!ids.has(id)) errors.push(`slices/${slug}: builtOn '${id}' is no question`);
  }
  return errors;
}

const numberOf = (id: string): number => Number(id.slice(2));
const questionIdFor = (n: number): string => `Q-${String(n).padStart(3, "0")}`;
const union = (...lists: string[][]): string[] => [...new Set(lists.flat())];
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** Two questions of one slice are the same one when kind, anchor and wording agree. */
const identity = (question: { kind: string; anchor: Anchor; question: string }): string =>
  JSON.stringify([question.kind, question.anchor.hotspot ?? "", question.anchor.term ?? "", question.anchor.adr ?? "", oneLine(question.question)]);

/**
 * A drafter's report becomes questions of the store. The store gives out the Q- IDs and resolves the local keys in
 * `after`. Merging the same report again – a slice cut off before its commit – gives the same store: a question
 * keeps its ID, answer and state. A draft merged again replaces the slice's unanswered questions it no longer names.
 */
export function mergeReport(store: QuestionStore, slug: string, report: DrafterReport, computed: SliceFacts): QuestionStore {
  if (report.slice !== slug) throw new Error(`the report is for slice '${report.slice}', not '${slug}'`);
  if (report.result === "blocked") throw new Error(`the report of slice '${slug}' is blocked – there is nothing to merge`);
  const shape = closed(["key", ...Object.keys(questionFields)], { key: text, ...questionFields });
  const errors = report.questions.flatMap((question) => schemaErrors(question, shape).map((error) => `question ${question.key}: ${error}`));
  if (errors.length) throw new Error(errors.join("\n"));
  errors.push(...report.questions.flatMap((question) => optionErrors(`question ${question.key}`, question)));
  const keys = report.questions.map((question) => question.key);
  if (new Set(keys).size !== keys.length) errors.push("two questions have the same key");

  const ownIds = new Set(store.questions.filter((question) => question.slice === slug).map((question) => question.id));
  const own = new Map(store.questions.filter((question) => question.slice === slug).map((question) => [identity(question), question]));
  let highest = Math.max(0, ...store.questions.map((question) => numberOf(question.id)));
  const idOf = new Map(report.questions.map((question) => [question.key, own.get(identity(question))?.id ?? questionIdFor((highest += 1))]));
  const named = new Set(idOf.values());
  if (new Set(report.questions.map(identity)).size !== report.questions.length) errors.push("two questions of the report ask the same");

  const previous = store.slices[slug];
  const dropped = new Set(
    report.mode === "draft"
      ? [...own.values()].filter((question) => !named.has(question.id) && !question.answer && !question.applied).map((question) => question.id)
      : [],
  );
  const kept = store.questions.filter((question) => !dropped.has(question.id));
  const known = new Set([...kept.map((question) => question.id), ...named]);

  const merged: Question[] = report.questions.map(({ key, after, ...fields }) => {
    const id = idOf.get(key)!;
    const before = kept.find((question) => question.id === id);
    const resolved = after.map((other) => idOf.get(other) ?? other);
    for (const other of resolved) {
      if (other === id || !known.has(other)) errors.push(`question ${key}: after '${other}' is neither a key of the report nor a question`);
    }
    return {
      ...(before ?? { answer: null, applied: null, ...(report.mode === "revise" ? { added: "revision" as const } : {}) }),
      id,
      slice: slug,
      ...fields,
      after: resolved,
    };
  });

  const { at, ...facts } = computed;
  const withdrawn = new Set(report.mode === "revise" ? report.withdrawn ?? [] : []);
  for (const id of withdrawn) if (!ownIds.has(id)) errors.push(`withdrawn '${id}' is no question of slice '${slug}'`);
  if (errors.length) throw new Error(errors.join("\n"));

  const byId = new Map(merged.map((question) => [question.id, question]));
  const questions = [
    ...kept.map((question) => {
      const next = byId.get(question.id) ?? question;
      byId.delete(question.id);
      return withdrawn.has(next.id) && !next.withdrawn
        ? { ...next, withdrawn: { at, reason: "made moot by the revision" } }
        : next;
    }),
    ...byId.values(),
  ].map((question) => ({ ...question, after: question.after.filter((id) => !dropped.has(id)) }));

  const revising = report.mode === "revise" && previous !== undefined;
  const record: SliceRecord = {
    ...facts,
    slug,
    status: previous?.status ?? "drafted",
    builtOn: facts.builtOn.filter((id) => !dropped.has(id)),
    revise: null,
    revisions: (previous?.revisions ?? 0) + (revising && previous.revise ? 1 : 0),
  };
  // A draft lists what it found; a revision reads no new code, so it only adds what it noticed on the way.
  const key = (finding: Finding): string => `${finding.ref}\n${finding.note}`;
  const found = [...(revising ? previous.findings ?? [] : []), ...(report.findings ?? [])];
  const findings = [...new Map(found.map((finding) => [key(finding), finding])).values()];
  if (findings.length) record.findings = findings;
  if (revising) {
    // A revision adds to what the slice drafted and reused; its diff alone does not show the first draft.
    record.drafted = {
      ids: union(previous.drafted.ids, computed.drafted.ids),
      terms: union(previous.drafted.terms, computed.drafted.terms),
      adrs: union(previous.drafted.adrs, computed.drafted.adrs),
      docs: union(previous.drafted.docs, computed.drafted.docs),
    };
    record.reused = { ids: union(previous.reused.ids, computed.reused.ids), terms: union(previous.reused.terms, computed.reused.terms) };
    record.builtOn = union(previous.builtOn, record.builtOn);
  }
  return { ...store, slices: { ...store.slices, [slug]: record }, questions };
}

// --------------------------------------------------------------------------
// State, impact, order
// --------------------------------------------------------------------------
export type QuestionState = "open" | "talk" | "answered" | "applied" | "withdrawn";

const hotspotOf = (question: Question, model: Obj | null): Obj | undefined =>
  question.anchor.hotspot
    ? (model?.hotspots as Obj[] | undefined)?.find((hotspot) => hotspot.id === question.anchor.hotspot)
    : undefined;

/** The option the answer picked, by accepting or by letter. */
export function chosenOption(question: Question): Option | undefined {
  const { answer } = question;
  if (answer?.form !== "accept" && answer?.form !== "option") return undefined;
  return question.options.find((option) => option.key === answer.option);
}

/** "Still unclear" has been applied – the answer as it stands, not one typed since. */
const appliedAsOpen = (question: Question): boolean =>
  !!question.applied && !!chosenOption(question)?.keepsOpen && question.answer!.at <= question.applied.at;

/**
 * A question with a hotspot is open or closed as its hotspot is – never the other way round. The one exception: an
 * applied answer that says "still unclear" (`keepsOpen`) closes the question and leaves the hotspot open.
 */
export function questionState(question: Question, model: Obj | null): QuestionState {
  if (question.withdrawn) return "withdrawn";
  const hotspot = hotspotOf(question, model);
  if (appliedAsOpen(question) || (hotspot ? !isOpenHotspot(hotspot) : question.applied)) return "applied";
  if (!question.answer) return "open";
  return question.answer.form === "talk" ? "talk" : "answered";
}

export interface Impact {
  impact: number;
  /** Other slices that depend on the answer. */
  slices: string[];
  /** Questions that come after it, directly or further down. */
  questions: string[];
  /** IDs and terms it names, at most 10. */
  elements: number;
}

const intersects = (a: string[], b: string[]): boolean => a.some((value) => b.includes(value));

/** `5 × other slices + 3 × dependent questions + named elements`. */
export function impactOf(store: QuestionStore, id: string): Impact {
  const question = store.questions.find((entry) => entry.id === id);
  if (!question) throw new Error(`unknown question '${id}'`);
  const slices = Object.values(store.slices)
    .filter((slice) => slice.slug !== question.slice)
    .filter((slice) =>
      slice.builtOn.includes(id)
      || intersects(slice.reused.ids, question.affects.ids)
      || intersects(slice.reused.terms, question.affects.terms))
    .map((slice) => slice.slug);
  const below = new Set<string>();
  const queue = [id];
  while (queue.length) {
    const current = queue.pop()!;
    for (const other of store.questions) {
      if (other.withdrawn || other.id === id || below.has(other.id) || !other.after.includes(current)) continue;
      below.add(other.id);
      queue.push(other.id);
    }
  }
  const questions = [...below].sort((a, b) => numberOf(a) - numberOf(b));
  const elements = Math.min(10, question.affects.ids.length + question.affects.terms.length);
  return { impact: 5 * slices.length + 3 * questions.length + elements, slices, questions, elements };
}

/**
 * The questions with these IDs, by impact, then in the order of Phase 4, then by ID – and never before a question
 * of the list it comes after. A cycle of `after` is cut at the question that would stand first without it.
 */
export function orderQuestions(store: QuestionStore, ids: string[] = store.questions.map((question) => question.id)): Question[] {
  const wanted = new Set(ids);
  const ranked = store.questions
    .filter((question) => wanted.has(question.id))
    .map((question) => ({ question, impact: impactOf(store, question.id).impact }))
    .sort((a, b) =>
      b.impact - a.impact
      || QUESTION_KINDS.indexOf(a.question.kind) - QUESTION_KINDS.indexOf(b.question.kind)
      || numberOf(a.question.id) - numberOf(b.question.id))
    .map((entry) => entry.question);

  const out: Question[] = [];
  const waiting = new Set(ranked.map((question) => question.id));
  while (waiting.size) {
    const open = ranked.filter((question) => waiting.has(question.id));
    const next = open.find((question) => !question.after.some((id) => waiting.has(id))) ?? open[0];
    out.push(next);
    waiting.delete(next.id);
  }
  return out;
}

// --------------------------------------------------------------------------
// The document
// --------------------------------------------------------------------------
/** Which questions have a block with an answer line: all that are not closed, and closed ones to recheck. */
function blocks(store: QuestionStore, model: Obj | null): { open: Question[]; recheck: Question[]; closed: Question[] } {
  const ids: Record<"open" | "recheck" | "closed", string[]> = { open: [], recheck: [], closed: [] };
  for (const question of store.questions) {
    const state = questionState(question, model);
    if (state === "withdrawn") ids.closed.push(question.id);
    else if (state !== "applied") ids.open.push(question.id);
    else ids[question.recheck?.length ? "recheck" : "closed"].push(question.id);
  }
  return {
    open: orderQuestions(store, ids.open),
    recheck: orderQuestions(store, ids.recheck),
    closed: store.questions.filter((question) => ids.closed.includes(question.id)).sort((a, b) => numberOf(a.id) - numberOf(b.id)),
  };
}

const code = (value: string): string => `\`${value}\``;
const counted = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

/** A path or an ID is code, `commit <hash>` shows the hash as code, a sentence stays as it is. */
function evidenceLine({ ref, note }: Evidence): string {
  const flat = oneLine(ref);
  const commit = /^commit ([0-9a-f]{4,40})$/.exec(flat);
  const shown = commit ? `commit ${code(commit[1])}` : /^[^\s`]+$/.test(flat) ? code(flat) : flat;
  return `- ${shown}${note ? ` – ${oneLine(note)}` : ""}`;
}

function scopeCell(slice: SliceRecord): string {
  const library = slice.library ? ` + library ${code(slice.library)}` : "";
  if (slice.kind === "repository") return `the whole repository${library}`;
  if (slice.kind === "package") return `package ${code(slice.target)}${library}`;
  const size = slice.files === undefined ? "" : ` – ${counted(slice.files, "file")}`;
  const where = size && slice.layers?.length ? ` in ${slice.layers.map(code).join(", ")}` : "";
  return `concept ${code(slice.target)}${size}${where}${library}`;
}

/** The earlier slices whose questions this one built on, each with those questions. */
function buildsOn(store: QuestionStore, slice: SliceRecord): string {
  const bySlice = new Map<string, string[]>();
  for (const question of store.questions) {
    if (question.slice === slice.slug || !slice.builtOn.includes(question.id)) continue;
    bySlice.set(question.slice, [...(bySlice.get(question.slice) ?? []), question.id]);
  }
  return [...bySlice].map(([slug, ids]) => `${code(slug)} (${ids.join(", ")})`).join(", ") || "–";
}

function questionBlock(store: QuestionStore, question: Question, model: Obj | null): string[] {
  const { impact, slices, questions, elements } = impactOf(store, question.id);
  const depends = [
    question.affects.ids.map(code).join(", "),
    question.affects.terms.length ? `terms: ${question.affects.terms.map(oneLine).join(", ")}` : "",
    `slices: ${[question.slice, ...slices].map(code).join(", ")}`,
    questions.length ? `questions: ${questions.join(", ")}` : "",
  ].filter(Boolean);

  const waitsFor = question.after.some((id) => {
    const other = store.questions.find((entry) => entry.id === id);
    return other !== undefined && ["open", "talk"].includes(questionState(other, model));
  });
  const { hotspot, term, adr } = question.anchor;
  const links = [
    hotspot ? `Hotspot: ${hotspot}` : "",
    term ? `Term: ${oneLine(term)}` : "",
    adr ? `ADR: ${adr}` : "",
    question.after.length
      ? `After: ${question.after.join(", ")}${waitsFor ? ` – answer ${question.after.length > 1 ? "those" : "that one"} first` : ""}`
      : "",
  ].filter(Boolean);

  const answer = question.answer?.text;
  return [
    `### ${question.id} · ${question.kind} · slice ${code(question.slice)} · impact ${impact}`,
    "",
    `**${oneLine(question.question)}**`,
    "",
    "Evidence",
    ...question.evidence.map(evidenceLine),
    "",
    `Recommended: **${question.recommended}**`,
    "",
    "Options",
    ...question.options.flatMap((option) => [`- **${option.key}** – ${oneLine(option.answer)}`, `  → ${oneLine(option.consequence)}`]),
    "",
    `Depends on it: ${depends.join(" · ")}`,
    `Impact ${impact} = ${counted(slices.length, "other slice")} · ${counted(questions.length, "question")} · ${counted(elements, "element")}`,
    ...(links.length ? [links.join(" · ")] : []),
    "",
    `**Answer:**${answer ? ` ${answer}` : ""}`,
    "",
    "---",
    "",
  ];
}

/** One question as the document shows it, without the rule below it. */
export function renderQuestion(store: QuestionStore, id: string, model: Obj | null): string {
  const question = store.questions.find((entry) => entry.id === id);
  if (!question) throw new Error(`unknown question '${id}'`);
  return questionBlock(store, question, model).join("\n").replace(/\n+---\n*$/, "");
}

function closedLine(question: Question, model: Obj | null): string {
  const head = `- ${question.id} · slice ${code(question.slice)}`;
  if (question.withdrawn) return `${head} – withdrawn: ${oneLine(question.withdrawn.reason)}`;
  const hotspot = hotspotOf(question, model);
  const answer = question.answer
    ? oneLine(question.answer.text)
    : `resolved in ${question.anchor.hotspot}: ${oneLine(String(hotspot?.resolution ?? "no resolution recorded"))}`;
  const changed = question.applied ? [...question.applied.changed.ids.map(code), ...question.applied.changed.terms] : [];
  return [
    `${head} – ${answer}`,
    question.applied?.commit ? `commit ${code(question.applied.commit)}` : "",
    question.applied ? (changed.length ? `changed: ${changed.join(", ")}` : "changed nothing") : "",
  ].filter(Boolean).join(" · ");
}

/** The whole document. `generated` is the time of this render, for the frontmatter; it is never read back. */
export function renderDocument(store: QuestionStore, model: Obj | null, generated: string): string {
  const { open, recheck, closed: done } = blocks(store, model);
  const states = store.questions.map((question) => questionState(question, model));
  const count = (...wanted: QuestionState[]): number => states.filter((state) => wanted.includes(state)).length;
  const slices = Object.values(store.slices);
  const drafted = slices.length === 1 ? "One slice was" : `${NUMBERS[slices.length] ?? slices.length} slices were`;

  return [
    "---",
    "kataster: adopt-questions",
    "version: 1",
    `run: ${store.run}`,
    `branch: ${store.branch}`,
    `generated: ${generated}`,
    `open: ${count("open", "answered")}`,
    `talk: ${count("talk")}`,
    `applied: ${count("applied")}`,
    "---",
    "",
    `# Adoption questions – run ${store.run}`,
    "",
    `${drafted} drafted from the code. Each question below is something the code could not settle.`,
    "",
    "- Write after **Answer:** – nothing else in this file is read, and everything else is regenerated.",
    "- `ok` accepts the recommendation. A letter (`B`) picks that option. Anything else is your own answer.",
    "- `talk` (with a note if you like) puts the question into the live round of `/adopt answers`.",
    "- Empty stays open. The order is by impact: the first questions settle the most.",
    "- When you are done, or want to stop: run `/adopt answers`. It can run as often as you like.",
    ...(slices.some((slice) => slice.findings?.length)
      ? ["- *Findings* at the end are what the code does wrong or untidily – for your backlog, no answer needed."]
      : []),
    "",
    "## Slices of this run",
    "",
    "| Slice | Scope | Status | Open | Builds on |",
    "|---|---|---|---:|---|",
    ...slices.map((slice) => {
      const pending = open.filter((question) => question.slice === slice.slug).length;
      const status = slice.revise ? `${slice.status}, to revise${slice.revise.skipped ? " (set aside)" : ""}` : slice.status;
      return `| ${code(slice.slug)} | ${scopeCell(slice)} | ${status} | ${pending} | ${buildsOn(store, slice)} |`;
    }),
    "",
    "## Open",
    "",
    ...(open.length ? open.flatMap((question) => questionBlock(store, question, model)) : ["Nothing is open.", ""]),
    ...(recheck.length ? ["## To recheck", "", ...recheck.flatMap((question) => questionBlock(store, question, model))] : []),
    "## Answered",
    "",
    ...(done.length ? done.map((question) => closedLine(question, model)) : ["None yet."]),
    "",
    ...findingsSection(slices),
  ].join("\n");
}

/** Per slice, what its drafter found in the code. Not a question: nothing here is read back. */
function findingsSection(slices: SliceRecord[]): string[] {
  const listed = slices.filter((slice) => slice.findings?.length);
  if (!listed.length) return [];
  return [
    "## Findings",
    "",
    ...listed.flatMap((slice) => [
      `### Slice ${code(slice.slug)}`,
      "",
      ...slice.findings!.map(evidenceLine),
      "",
    ]),
  ];
}

// --------------------------------------------------------------------------
// The way back
// --------------------------------------------------------------------------
const QUESTION_HEADING = /^#{2,4}\s+(Q-\d{3,})\b/;
const OTHER_HEADING = /^#{1,3}\s/;
/** The marker as it is rendered. Preferred, so a re-wrapped sentence that starts a line with "answer:" is not one. */
const RENDERED_MARKER = /^\s*(?:>\s*)?\*\*Answer(?:\*\*\s*:|\s*:\s*\*\*)(.*)$/i;
const ANY_MARKER = /^\s*(?:>\s*)?\*{0,2}Answer\*{0,2}\s*:\s*\*{0,2}(.*)$/i;

/** The lines of each question block. A `#` inside a code fence of an answer does not end a block. */
function questionBlocks(markdown: string): { id: string; lines: string[] }[] {
  const out: { id: string; lines: string[] }[] = [];
  let current: { id: string; lines: string[] } | null = null;
  let fenced = false;
  for (const line of markdown.replaceAll("\r\n", "\n").split("\n")) {
    const heading = QUESTION_HEADING.exec(line);
    if (heading) {
      current = { id: heading[1], lines: [] };
      out.push(current);
      fenced = false;
      continue;
    }
    if (/^\s*(?:>\s*)?(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && OTHER_HEADING.test(line)) current = null;
    current?.lines.push(line);
  }
  return out;
}

function answerOf(lines: string[]): string | null {
  let marker = RENDERED_MARKER;
  let at = lines.findIndex((line) => marker.test(line));
  if (at < 0) {
    marker = ANY_MARKER;
    at = lines.findIndex((line) => marker.test(line));
  }
  if (at < 0) return null;
  const answer = [marker.exec(lines[at])![1], ...lines.slice(at + 1)].map((line) => line.replace(/^\s*>\s?/, "").trimEnd());
  const edge = (line: string): boolean => /^\s*(?:-{3,}|\*{3,}|_{3,}|\* \* \*)?\s*$/.test(line);
  while (answer.length && edge(answer.at(-1)!)) answer.pop();
  while (answer.length && !answer[0].trim()) answer.shift();
  return answer.join("\n").trim();
}

/** Question ID → the text after `**Answer:**`, `""` when nothing was written. Nothing else is read. */
export function parseAnswers(markdown: string): { answers: Map<string, string>; errors: string[] } {
  const answers = new Map<string, string>();
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const { id, lines } of questionBlocks(markdown)) {
    if (seen.has(id)) errors.push(`${id}: two blocks with this ID`);
    seen.add(id);
    const answer = answerOf(lines);
    if (answer === null) errors.push(`${id}: the block has no 'Answer:' line`);
    else answers.set(id, answer);
  }
  return { answers, errors };
}

export type Classified = { form: Answer["form"]; option?: string; text: string } | { error: string } | null;

/** What a person wrote: nothing, an accept word, an option letter, `talk`, or their own words. */
export function classifyAnswer(answer: string, question: Pick<Question, "options" | "recommended">): Classified {
  const typed = answer.trim();
  if (!typed) return null;
  if (/^(?:ok|yes|y)\.?$/i.test(typed)) return { form: "accept", option: question.recommended, text: typed };
  const letter = /^([a-z])[.)]?$/i.exec(typed)?.[1].toUpperCase();
  if (letter) {
    if (question.options.some((option) => option.key === letter)) return { form: "option", option: letter, text: typed };
    return { error: `'${typed}' is no option (${question.options.map((option) => option.key).join(", ")})` };
  }
  if (/^talk(?![\p{L}\p{N}_-])/iu.test(typed)) return { form: "talk", text: typed };
  return { form: "free", text: typed };
}

/** The note after `talk`, empty when there is none. */
export const talkNote = (answer: string): string => answer.trim().replace(/^talk[\s:.,;–—-]*/i, "").trim();

/**
 * What to render over a document that exists, so that no typed answer is lost: the store as given, with what stands
 * after `Answer:` in `markdown` – recorded or not. The result is only for rendering; recording is `applyAnswers`.
 * `errors`: what the new document could not hold.
 */
export function keepTyped(store: QuestionStore, markdown: string, model: Obj | null): { view: QuestionStore; errors: string[] } {
  const { answers, errors } = parseAnswers(markdown);
  const known = new Set(store.questions.map((question) => question.id));
  for (const [id, typed] of answers) {
    if (typed && !known.has(id)) errors.push(`${id}: the document holds an answer, but the store has no such question`);
  }
  const questions = store.questions.map((question): Question => {
    const typed = answers.get(question.id);
    if (typed === undefined || typed === (question.answer?.text ?? "")) return question;
    const state = questionState(question, model);
    if (state === "withdrawn" || (state === "applied" && !question.recheck?.length)) {
      if (typed) errors.push(`${question.id}: the document holds an answer the store does not, and the question is closed`);
      return question;
    }
    const classified = classifyAnswer(typed, question);
    // An emptied line stays empty; what was applied keeps its record.
    if (!classified) return state === "applied" ? question : { ...question, answer: null };
    const answer = "error" in classified ? { form: "free" as const, text: typed } : classified;
    return { ...question, answer: { ...answer, at: question.answer?.at ?? "" } };
  });
  return { view: { ...store, questions }, errors };
}

/**
 * Records the parsed answers. With an error the store comes back unchanged. An answer to an applied question that
 * differs from the applied one is kept and marks the question for a recheck.
 */
export function applyAnswers(
  store: QuestionStore,
  answers: ReadonlyMap<string, string>,
  now: string,
  model: Obj | null = null,
): { store: QuestionStore; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map(store.questions.map((question) => [question.id, question]));
  for (const id of answers.keys()) if (!byId.has(id)) errors.push(`${id}: the store has no such question`);

  const questions = store.questions.map((question): Question => {
    const state = questionState(question, model);
    const typed = answers.get(question.id);
    if (typed === undefined) {
      if (state !== "withdrawn" && (state !== "applied" || question.recheck?.length)) errors.push(`${question.id}: its block is missing`);
      return question;
    }
    if (state === "withdrawn") return question;
    const classified = classifyAnswer(typed, question);
    if (classified && "error" in classified) {
      errors.push(`${question.id}: ${classified.error}`);
      return question;
    }
    const same = classified?.text === question.answer?.text;
    if (state === "applied") {
      if (!classified || same) return question;
      warnings.push(`${question.id}: the answer differs from the applied one – it goes to a recheck`);
      return { ...question, answer: { ...classified, at: now }, recheck: union(question.recheck ?? [], [question.id]) };
    }
    if (same) return question;
    return { ...question, answer: classified ? { ...classified, at: now } : null };
  });

  const next = { ...store, questions };
  const after = new Map(questions.map((question) => [question.id, question]));
  for (const question of questions) {
    if (!question.answer || question.answer.form === "talk" || questionState(question, model) !== "answered") continue;
    for (const id of question.after) {
      const other = after.get(id);
      if (other && ["open", "talk"].includes(questionState(other, model))) {
        warnings.push(`${question.id} is answered before ${id} – ${id} may reopen it`);
      }
    }
  }
  return errors.length ? { store, errors, warnings } : { store: next, errors, warnings };
}

// --------------------------------------------------------------------------
// The answers flow: what is to apply, what to ask live, what is done
// --------------------------------------------------------------------------
/** An answer is there to be applied: none was yet, or another one has been recorded since. `talk` is no answer. */
export const isPending = (question: Question): boolean =>
  !question.withdrawn && !!question.answer && question.answer.form !== "talk"
  && (!question.applied || question.answer.at > question.applied.at);

/**
 * The answers in the order they are applied, each batch with its own `applied` and commit: the accepted ones of one
 * slice together, every other answer alone, and none before one it comes after. An answer on a question that is to be
 * rechecked is not among them – that one goes to the live round.
 */
export function applyBatches(store: QuestionStore): Question[][] {
  const pending = orderQuestions(store, store.questions
    .filter((question) => isPending(question) && !question.recheck?.length)
    .map((question) => question.id));
  const batches: Question[][] = [];
  for (const question of pending) {
    if (question.answer!.form === "accept") {
      const at = batches.findIndex((batch) => batch[0].answer!.form === "accept" && batch[0].slice === question.slice);
      const later = batches.slice(at + 1).flat().map((other) => other.id);
      if (at >= 0 && !question.after.some((id) => later.includes(id))) {
        batches[at].push(question);
        continue;
      }
    }
    batches.push([question]);
  }
  return batches;
}

export type LiveReason = "talk" | "new" | "recheck" | "free";

function liveReason(question: Question, model: Obj | null): LiveReason | null {
  if (question.withdrawn) return null;
  const state = questionState(question, model);
  // Also an applied answer whose hotspot is open again: nothing else would ever bring it up.
  if (question.recheck?.length || (question.applied && state !== "applied" && !isPending(question) && state !== "talk")) return "recheck";
  if (state === "talk") return "talk";
  if (question.added && state === "open") return "new";
  return isPending(question) && question.answer!.form === "free" ? "free" : null;
}

/**
 * What the live round has to ask, in the order of the document: `talk` answers, questions asked since the drafting run
 * that have no answer, answers whose basis moved, and free answers that are not applied.
 */
export function frontierOf(store: QuestionStore, model: Obj | null): { question: Question; why: LiveReason }[] {
  const why = new Map(store.questions.map((question) => [question.id, liveReason(question, model)]));
  return orderQuestions(store, [...why].filter(([, reason]) => reason).map(([id]) => id))
    .map((question) => ({ question, why: why.get(question.id)! }));
}

/** What keeps the questions of a slice from being closed: no applied answer, one to recheck, or a newer one. */
export const openOfSlice = (store: QuestionStore, slug: string, model: Obj | null): Question[] =>
  store.questions.filter((question) =>
    question.slice === slug && !question.withdrawn
    && (questionState(question, model) !== "applied" || !!question.recheck?.length || isPending(question)));

const ADDED_SCHEMA: Obj = closed(["slice", "kind", "question", "evidence", "options", "recommended", "affects", "anchor"], {
  key: text,
  slice: text,
  ...questionFields,
});

/**
 * A question from the live round: the shape of a report question, with the slice it belongs to; `after` names Q- IDs.
 * The same question of the same slice is not asked twice. Throws with one line per problem.
 */
export function addQuestion(store: QuestionStore, raw: unknown, model: Obj | null): { store: QuestionStore; id: string; existed: boolean } {
  const shape = schemaErrors(raw, ADDED_SCHEMA);
  if (shape.length) throw new Error(shape.join("\n"));
  const { key: _key, slice, after = [], ...fields } = raw as Omit<ReportQuestion, "after"> & { slice: string; after?: string[] };
  if (!store.slices[slice]) throw new Error(`the store has no slice '${slice}' (it has: ${Object.keys(store.slices).join(", ")})`);
  const same = store.questions.find((question) => question.slice === slice && !question.withdrawn && identity(question) === identity(fields));
  if (same) return { store, id: same.id, existed: true };

  const errors = optionErrors("the question", fields);
  for (const id of after) if (!store.questions.some((question) => question.id === id)) errors.push(`after '${id}' is no question`);
  const { hotspot } = fields.anchor;
  if (hotspot) {
    const found = (model?.hotspots as Obj[] | undefined)?.find((entry) => entry.id === hotspot);
    if (!found) errors.push(`${hotspot} is not in events.yaml – open the hotspot first`);
    else if (!isOpenHotspot(found)) errors.push(`${hotspot} is resolved – a question needs an open hotspot`);
    const other = store.questions.find((question) => !question.withdrawn && question.anchor.hotspot === hotspot);
    if (other) errors.push(`${hotspot} has its question already (${other.id}) – a new matter is a new hotspot`);
  }
  if (errors.length) throw new Error(errors.join("\n"));

  const id = questionIdFor(Math.max(0, ...store.questions.map((question) => numberOf(question.id))) + 1);
  const question: Question = { answer: null, applied: null, added: "live", id, slice, ...fields, after };
  return { store: { ...store, questions: [...store.questions, question] }, id, existed: false };
}

// --------------------------------------------------------------------------
// Store and discovery files agree
// --------------------------------------------------------------------------
const MODEL_LISTS = [
  "actors", "external_systems", "bounded_contexts", "aggregates", "events", "commands", "policies", "read_models", "flows",
];

/**
 * What a hotspot, a term, an ADR and a question say about each other. A hotspot resolved outside the document closes
 * its question; that is a warning.
 */
export function consistencyErrors(
  store: QuestionStore,
  model: Obj,
  glossary: { term: string; text: string }[],
  adrs: AdrInfo[],
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const list = (key: string): Obj[] => (Array.isArray(model[key]) ? model[key] : []);
  const ids = new Set(MODEL_LISTS.flatMap((key) => list(key).map((item) => String(item.id))));
  const hotspots = new Map(list("hotspots").map((hotspot) => [String(hotspot.id), hotspot]));
  const terms = new Set(glossary.map((entry) => entry.term));
  const adrNumbers = new Set(adrs.map((adr) => adrNumber(adr.file)));
  const live = store.questions.filter((question) => !question.withdrawn);
  // An applied answer may have renamed or removed what an older question still names.
  const moved = new Set(live.flatMap((question) => [...(question.applied?.changed.ids ?? []), ...(question.applied?.changed.terms ?? [])]));

  for (const question of live) {
    const { hotspot, term, adr } = question.anchor;
    if (HOTSPOT_KINDS.has(question.kind) && !hotspot) errors.push(`${question.id}: a ${question.kind} question needs a hotspot`);
    if (hotspot && !hotspots.has(hotspot)) errors.push(`${question.id}: ${hotspot} is not in events.yaml`);
    const resolved = hotspot ? hotspots.get(hotspot) : undefined;
    if (resolved && !isOpenHotspot(resolved) && !question.applied) {
      warnings.push(`${question.id}: ${hotspot} was resolved outside the document – its resolution is taken as the answer`);
    }
    if (questionState(question, model) === "applied") continue;

    const unknown = (what: string, name: string): void => {
      (moved.has(name) ? warnings : errors).push(`${question.id}: ${what} '${name}' ${moved.has(name) ? "was changed by an applied answer" : "does not exist"}`);
    };
    for (const id of question.affects.ids) if (!ids.has(id)) unknown("affected ID", id);
    for (const name of question.affects.terms) if (!terms.has(name)) unknown("affected term", name);
    if (term && !terms.has(term)) unknown("anchor term", term);
    if (adr && !adrNumbers.has(adr)) errors.push(`${question.id}: there is no ADR ${adr}`);
  }

  for (const slice of Object.values(store.slices)) {
    const where = `slice ${slice.slug}`;
    for (const id of slice.drafted.ids.filter((entry) => hotspots.has(entry))) {
      const asking = live.filter((question) => question.anchor.hotspot === id).map((question) => question.id);
      // A hotspot that is resolved has nothing left to ask – a revision may have withdrawn its question.
      if (asking.length === 0 && isOpenHotspot(hotspots.get(id)!)) errors.push(`${where}: ${id} has no question`);
      if (asking.length > 1) errors.push(`${where}: ${id} has more than one question (${asking.join(", ")})`);
    }
    for (const aggregate of list("aggregates")) {
      if (aggregate.status !== "unresolved" || !slice.drafted.ids.includes(aggregate.id)) continue;
      const asked = [...hotspots.values()].some((hotspot) =>
        isOpenHotspot(hotspot)
        && (hotspot.refs ?? []).includes(aggregate.id)
        && live.some((question) => question.anchor.hotspot === hotspot.id));
      if (!asked) errors.push(`${where}: ${aggregate.id} is unresolved and has no open hotspot with a question`);
    }
    for (const entry of glossary) {
      if (!slice.drafted.terms.includes(entry.term) || !entry.text.includes("[OPEN]")) continue;
      if (!live.some((question) => question.anchor.term === entry.term)) errors.push(`${where}: term '${entry.term}' is [OPEN] and has no question`);
    }
    for (const adr of adrs) {
      const number = adrNumber(adr.file);
      if (!slice.drafted.adrs.includes(number) || adr.status.toLowerCase() !== "proposed") continue;
      if (!live.some((question) => question.anchor.adr === number)) errors.push(`${where}: ADR ${number} is proposed and has no question`);
    }
  }
  return { errors, warnings };
}

// --------------------------------------------------------------------------
// Changed elements and the ripple
//
// Computed from two states of the discovery files, never from what a model says it changed.
// --------------------------------------------------------------------------
export interface GroupedEntry {
  term: string;
  text: string;
  /** The heading the entry stands under – the context group; empty before the first heading. */
  group?: string;
}

/** The entries of one glossary file, each with its context group. */
export function groupedGlossary(markdown: string): Required<GroupedEntry>[] {
  const [first, ...rest] = markdown.replaceAll("\r\n", "\n").split(/^#{1,6}[ \t]+(.*)$/m);
  const sections = [["", first]];
  for (let i = 0; i < rest.length; i += 2) sections.push([rest[i].trim(), rest[i + 1]]);
  return sections.flatMap(([group, body]) => glossaryEntries(body).map((entry) => ({ ...entry, group })));
}

/** What of one state of the discovery files can change, be drafted or be referred to. */
export interface Snapshot {
  /** Every element of the model but the hotspots: what it is called, where it belongs and what it names. */
  elements: Map<string, { name: string; context: string; aggregate: string; refs: string[] }>;
  /** Hotspot ID → what it refers to. A hotspot is drafted and refers, but never counts as changed. */
  hotspots: Map<string, string[]>;
  /** Term → the group of each of its entries. */
  terms: Map<string, string[]>;
  /** The words listed under an `_Avoid_`, in lower case. */
  avoided: Set<string>;
}

/** The fields of an element that name other elements. */
const REFERENCE_FIELDS = ["context", "aggregate", "actor", "produces", "when", "then", "fed_by", "used_by", "sequence"];

function avoidedWords(entry: string): string[] {
  return [...entry.matchAll(/^[_*]Avoid[_*]\s*:(.*)$/gim)]
    .flatMap((line) => line[1].replace(/\([^)]*\)/g, "").split(/[,;]/))
    .map((word) => word.replace(/[`"'*]/g, "").trim().replace(/\.$/, "").toLowerCase())
    .filter(Boolean);
}

/** `model` is `events.yaml` (null when there is none yet), `entries` those of every glossary file. */
export function snapshot(model: Obj | null, entries: GroupedEntry[]): Snapshot {
  const list = (key: string): Obj[] => (Array.isArray(model?.[key]) ? model[key] : []);
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const elements: Snapshot["elements"] = new Map(MODEL_LISTS.flatMap((key) => list(key).map((item) => [
    String(item.id),
    {
      name: text(item.name),
      context: text(item.context),
      aggregate: text(item.aggregate),
      refs: REFERENCE_FIELDS.flatMap((field) => [item[field]].flat()).filter((ref): ref is string => text(ref) !== ""),
    },
  ])));
  const terms = new Map<string, string[]>();
  for (const { term, group } of entries) terms.set(term, [...(terms.get(term) ?? []), group ?? ""]);
  return {
    elements,
    hotspots: new Map(list("hotspots").map((hotspot) => [String(hotspot.id), [hotspot.refs ?? []].flat().map(String)])),
    terms,
    avoided: new Set(entries.flatMap((entry) => avoidedWords(entry.text))),
  };
}

/**
 * An ID has changed when it is gone or its name, context or aggregate differs; a term when an entry left its group
 * (removed, renamed or moved) or the word is newly to be avoided. What is only added changes nothing, and neither
 * does a new wording of a definition, a description, evidence, an invariant or a status.
 */
export function changedElements(before: Snapshot, after: Snapshot): Elements {
  const ids = [...before.elements]
    .filter(([id, was]) => {
      const is = after.elements.get(id);
      return !is || is.name !== was.name || is.context !== was.context || is.aggregate !== was.aggregate;
    })
    .map(([id]) => id);
  const terms = [...before.terms]
    .filter(([term, groups]) => {
      const word = term.toLowerCase();
      if (after.avoided.has(word) && !before.avoided.has(word)) return true;
      return groups.some((group) => !after.terms.get(term)?.includes(group));
    })
    .map(([term]) => term);
  return { ids, terms };
}

/**
 * What a draft added and what of the earlier state it stands on: the IDs its new elements name, and the earlier terms
 * that occur in the lines it added.
 */
export function draftedAndReused(before: Snapshot, after: Snapshot, addedLines: string[]): { drafted: Elements; reused: Elements } {
  const references = new Map([
    ...[...after.elements].map(([id, element]) => [id, element.refs] as const),
    ...after.hotspots,
  ]);
  const earlier = (id: string): boolean => before.elements.has(id) || before.hotspots.has(id);
  const ids = [...references.keys()].filter((id) => !earlier(id));
  const terms = [...after.terms]
    .filter(([term, groups]) => groups.length > (before.terms.get(term)?.length ?? 0))
    .map(([term]) => term);
  const words = [...before.terms.keys()].map((term) => ({ term, text: term }));
  return {
    drafted: { ids, terms },
    reused: {
      ids: union(ids.flatMap((id) => references.get(id)!)).filter(earlier),
      terms: usedGlossaryEntries(words, addedLines.join("\n")),
    },
  };
}

/** What moved the model: an applied answer (its Q- ID), or the revision of a slice and what it was revised for. */
export type RippleSource = string | { slice: string; because: string[] };

export interface Ripple {
  revise: ({ slug: string } & Elements)[];
  /** Applied questions whose answer stood on something that moved. */
  recheck: string[];
}

/** Does applying this answer leave the draft others built on as it was? */
function draftStands(question: Question): boolean {
  const { answer, applied } = question;
  // Applied before: only another answer than that one moves anything.
  if (applied) return !answer || answer.at <= applied.at;
  return question.options.some((option) => option.key === answer?.option && option.keepsDraft);
}

/**
 * Which slices are to be revised and which answers to be checked again. A slice depends on an answer when it reused
 * a changed element, or built on the question and the draft did not stay as it was. A revision marks only slices
 * after the revised one, so one sweep in plan order ends.
 */
export function rippleOf(store: QuestionStore, source: RippleSource, changed: Elements): Ripple {
  const because = typeof source === "string" ? [source] : source.because;
  const slugs = Object.keys(store.slices);
  let candidates: string[];
  let builtOn: string | null = null;
  if (typeof source === "string") {
    const question = store.questions.find((entry) => entry.id === source);
    if (!question) throw new Error(`unknown question '${source}'`);
    candidates = slugs.filter((slug) => slug !== question.slice);
    if (changed.ids.length || changed.terms.length || !draftStands(question)) builtOn = source;
  } else {
    if (!store.slices[source.slice]) throw new Error(`unknown slice '${source.slice}'`);
    // The store holds the slices in the order they were drafted: the order of the plan.
    candidates = slugs.slice(slugs.indexOf(source.slice) + 1);
  }

  const revise = candidates.flatMap((slug) => {
    const slice = store.slices[slug];
    const ids = slice.reused.ids.filter((id) => changed.ids.includes(id));
    const terms = slice.reused.terms.filter((term) => changed.terms.includes(term));
    const built = builtOn !== null && slice.builtOn.includes(builtOn);
    return ids.length || terms.length || built ? [{ slug, ids, terms }] : [];
  });
  const recheck = store.questions
    .filter((question) => question.applied && !question.withdrawn && !because.includes(question.id))
    .filter((question) => intersects(question.affects.ids, changed.ids) || intersects(question.affects.terms, changed.terms))
    .map((question) => question.id);
  return { revise, recheck };
}

/**
 * Writes the ripple into the store: the revise marks and the rechecks. An applied answer also gets its changed set
 * recorded and is no longer to be rechecked itself; the commit is filled in by whoever makes it. A mark that gets a new
 * reason is no longer set aside.
 */
export function markRipple(store: QuestionStore, source: RippleSource, changed: Elements, now: string): QuestionStore {
  const because = typeof source === "string" ? [source] : source.because;
  const { revise, recheck } = rippleOf(store, source, changed);
  const slices = { ...store.slices };
  for (const { slug, ids, terms } of revise) {
    const mark = slices[slug].revise ?? { because: [], ids: [], terms: [] };
    slices[slug] = {
      ...slices[slug],
      revise: { because: union(mark.because, because), ids: union(mark.ids, ids), terms: union(mark.terms, terms) },
    };
  }
  const questions = store.questions.map((question): Question => {
    if (question.id === source) {
      const { recheck: _checked, ...rest } = question;
      const earlier = question.applied?.changed ?? { ids: [], terms: [] };
      return {
        ...rest,
        applied: { at: now, commit: null, changed: { ids: union(earlier.ids, changed.ids), terms: union(earlier.terms, changed.terms) } },
      };
    }
    return recheck.includes(question.id) ? { ...question, recheck: union(question.recheck ?? [], because) } : question;
  });
  return { ...store, slices, questions };
}

/** The slices marked for revision, in the order of the plan. */
export function reviseOrder(store: QuestionStore, plan: Pick<AdoptionPlan, "slices">): string[] {
  const position = new Map(plan.slices.map((slice) => [slice.slug, slice.position]));
  return Object.values(store.slices)
    .filter((slice) => slice.revise)
    .map((slice) => slice.slug)
    .sort((a, b) => (position.get(a) ?? Infinity) - (position.get(b) ?? Infinity));
}

/** Was this slice's revision set aside in this pass of the answers? A later pass tries it again. */
export const isSetAside = (slice: SliceRecord, pass: number): boolean => slice.revise?.skipped?.pass === pass;

/** Sets a revision that cannot be done aside: the slice keeps its mark and stays drafted. */
export function skipRevision(store: QuestionStore, slug: string, reason: string, pass: number): QuestionStore {
  const slice = store.slices[slug];
  if (!slice?.revise) throw new Error(`slice '${slug}' is not marked for revision`);
  const revise = { ...slice.revise, skipped: { pass, reason: oneLine(reason) } };
  return { ...store, slices: { ...store.slices, [slug]: { ...slice, revise } } };
}
