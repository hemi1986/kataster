/**
 * The questions of a run (plan T12): what goes into the question store (`<run>/questions.json`), the document the user
 * answers (`.kataster/questions-<run>.md` in the main checkout, E20) and the rows of `docs/stories/OPEN_QUESTIONS.md`.
 *
 *   syncQuestions    the store from the state of the run: what is asked, what blocks which story
 *   renderQuestions  the document; only the text after `**Answer:**` is read back (`lib/questions-doc.ts`)
 *   writeQuestions   both, keeping what the user typed
 *   addOpenQuestions the applied answers as rows of the table, in a worktree
 *
 * The store is the source, the document a view of it. `kataster staffellauf answers` (`answers.ts`) reads the document and
 * applies what it finds; this module never changes a story.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { classifyAnswer, parseAnswers } from "../lib/questions-doc.ts";
import { currentRound, openFindings } from "./decide.ts";
import { LIMIT_BLOCKS } from "./machine.ts";
import type { Store } from "./store.ts";
import type { Finding, QuestionOption, QuestionStore, RunState, StoreQuestion, StoryRun } from "./types.ts";

export const OPEN_QUESTIONS_FILE = "docs/stories/OPEN_QUESTIONS.md";

/** The document of a run, in the main checkout: `.kataster/` is ignored by git. */
export const questionsDocPath = (root: string, run: string): string => join(root, ".kataster", `questions-${run}.md`);

export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A question text as it is compared: case and spaces aside. */
export const norm = (text: string): string => oneLine(text).toLowerCase();

/** The same question of a story: the same source and the same words, case and spaces aside. */
const identity = (q: Pick<StoreQuestion, "story" | "source" | "question">): string => JSON.stringify([q.story, q.source, norm(q.question)]);

const questionId = (n: number): string => `Q-${String(n).padStart(3, "0")}`;

// --------------------------------------------------------------------------
// The store
// --------------------------------------------------------------------------
type Candidate = Pick<StoreQuestion, "source" | "blocking" | "kind" | "question" | "evidence" | "options" | "recommended">;

const where = (f: Finding): string => `${f.file}${f.line === null ? "" : `:${f.line}`}`;

/**
 * The question the orchestrator asks where nobody else did: a story the review or the round limit stopped. With open
 * findings it can get one more round or accept them – a merge blocker is never accepted, the story goes back to planning
 * instead. Without one (red checks, a conflict) there is nothing to accept either.
 */
function generated(story: StoryRun): Candidate {
  const findings = openFindings(story);
  const blocked = story.blocked!;
  const failed = story.stalled?.kind === "gates" ? story.stalled.failed : [];
  const conflict = story.stalled?.kind === "conflict" ? story.stalled.files : [];

  let question: string;
  let evidence: string;
  let fix: string;
  if (findings.length) {
    question = findings.map((f) => `${f.id} (${where(f)}): ${oneLine(f.finding)}`).join("; ");
    evidence = blocked.detail;
    fix = `fix it like this: ${findings.map((f) => `${f.id} ${oneLine(f.suggestion)}`).join("; ")}`;
  } else {
    const checks = failed.map((g) => `${g.name} – ${oneLine(g.summary)}`).join("; ");
    question = `The story is not through after its fix rounds${checks ? `: ${checks}` : conflict.length ? `: the merge conflicts in ${conflict.join(", ")}` : `: ${oneLine(blocked.detail)}`}`;
    evidence = blocked.detail;
    fix = failed.length ? "fix the failing checks" : conflict.length ? "resolve the conflict with the integration branch" : "finish the story";
  }
  const round: QuestionOption = { key: "A", answer: `One more fix round, ${fix}`, consequence: "The story goes back to the builder for one more round, past the round limit.", effect: "round" };
  const accept = findings.length > 0 && !findings.some((f) => f.mergeBlocker !== null);
  const other: QuestionOption = accept
    ? { key: "B", answer: "Accept the finding and note it", consequence: "The story is merged with it; the summary and OPEN_QUESTIONS.md list it. Once the pull request is merged, the story is built again instead and told that the finding is accepted.", effect: "accept" }
    : { key: "B", answer: "Send the story back to planning", consequence: "It stays blocked as `spec`; rework it with /review-stories. `answers` does not resume it.", effect: "replan" };
  return { source: "orchestrator", blocking: true, kind: "technical", question, evidence, options: [round, other], recommended: "A" };
}

const optionsOf = (options: { key: string; answer: string; consequence: string }[]): QuestionOption[] =>
  options.map(({ key, answer, consequence }) => ({ key, answer, consequence }));

/** What a story asks: the builder's questions and the reviewers' (`domain`, `product` of every round), and what blocks. */
function candidatesOf(story: StoryRun): Candidate[] {
  const out: Candidate[] = [];
  const kind = story.phase === "blocked" ? story.blocked!.kind : null;
  const top = currentRound(story);
  const blockers = kind === "review-block" ? top.filter((r) => r.verdict === "block" && r.questions.length) : [];

  for (const record of story.reviews) {
    for (const q of record.questions) {
      const blocks = blockers.includes(record);
      if (!blocks && q.kind !== "domain" && q.kind !== "product") continue;
      out.push({ source: record.agent, blocking: blocks, kind: q.kind, question: q.question, evidence: q.evidence, options: optionsOf(q.options), recommended: q.recommended });
    }
  }
  if (kind === "question" || kind === "spec") {
    for (const q of story.asked ?? []) {
      out.push({ source: "builder", blocking: true, kind: q.kind, question: q.question, evidence: q.evidence, options: optionsOf(q.options), recommended: q.recommended });
    }
  }
  if (kind !== null && LIMIT_BLOCKS.includes(kind) && !blockers.length) out.push(generated(story));
  return out;
}

/**
 * The store after the state of the run: new questions get the next ID, a question that is there keeps its ID. A question
 * that had been answered and blocks the story again is open again (the earlier answer stays with it). A question whose
 * story no longer waits for it does not block any more. Nothing is ever removed.
 */
export function syncQuestions(store: QuestionStore, run: Pick<RunState, "stories">, now: string): QuestionStore {
  const questions = store.questions.map((q) => ({ ...q }));
  const byIdentity = new Map(questions.map((q) => [identity(q), q]));
  let highest = Math.max(0, ...questions.map((q) => Number(q.id.slice(2))));
  const waiting = new Set<string>();

  for (const story of Object.values(run.stories)) {
    for (const candidate of candidatesOf(story)) {
      const key = identity({ ...candidate, story: story.id });
      const known = byIdentity.get(key);
      if (!known) {
        const added: StoreQuestion = { id: questionId((highest += 1)), story: story.id, ...candidate, answer: null, askedAt: now, appliedAt: null };
        questions.push(added);
        byIdentity.set(key, added);
        if (added.blocking) waiting.add(added.id);
        continue;
      }
      if (!candidate.blocking) continue;
      waiting.add(known.id);
      // Asked again after it was answered: only a block that came later than the answer opens it (a `spec` block stays).
      if (known.appliedAt !== null && story.blocked!.at > known.appliedAt) {
        known.earlier = [...(known.earlier ?? []), ...(known.answer === null ? [] : [known.answer])];
        known.answer = null;
        known.appliedAt = null;
        delete known.continuedIn;
      }
      if (known.appliedAt === null) Object.assign(known, { blocking: true, options: candidate.options, recommended: candidate.recommended, evidence: candidate.evidence });
    }
  }
  for (const q of questions) if (q.appliedAt === null && !waiting.has(q.id)) q.blocking = false;
  return { ...store, questions };
}

// --------------------------------------------------------------------------
// The document
// --------------------------------------------------------------------------
/** Blocking ones first, then by ID. */
export const openQuestions = (store: QuestionStore): StoreQuestion[] =>
  store.questions
    .filter((q) => q.appliedAt === null)
    .sort((a, b) => Number(b.blocking) - Number(a.blocking) || Number(a.id.slice(2)) - Number(b.id.slice(2)));

const code = (value: string): string => `\`${value}\``;

function questionBlock(question: StoreQuestion, story: StoryRun | undefined, typed: string | undefined): string[] {
  const answer = typed ?? "";
  return [
    `### ${question.id} · ${question.kind} · story ${code(question.story)}${question.blocking ? " · blocks" : ""}`,
    "",
    `**${oneLine(question.question)}**`,
    "",
    "Evidence",
    `- ${oneLine(question.evidence) || "–"}`,
    "",
    `Recommended: **${question.recommended}**`,
    "",
    "Options",
    ...question.options.flatMap((o) => [`- **${o.key}** – ${oneLine(o.answer)}`, `  → ${oneLine(o.consequence)}`]),
    "",
    ...(question.blocking && story?.blocked?.kind === "spec"
      ? ["This story is blocked as `spec`: `kataster staffellauf answers` does not resume it – rework it with `/review-stories`. Your answer is recorded in OPEN_QUESTIONS.md.", ""]
      : []),
    ...(question.earlier?.length ? [`Earlier answer: ${question.earlier.map(oneLine).join(" · ")}`, ""] : []),
    `**Answer:**${answer ? ` ${answer}` : ""}`,
    "",
    "---",
    "",
  ];
}

/** The blocked stories nothing in the document can continue. */
function withoutQuestion(store: QuestionStore, run: Pick<RunState, "stories">): string[] {
  return Object.values(run.stories)
    .filter((s) => s.phase === "blocked")
    .filter((s) => !store.questions.some((q) => q.story === s.id && q.blocking && (q.appliedAt === null || q.continuedIn !== undefined)))
    .map((s) => {
      const after = s.blocked!.kind === "spec"
        ? "Rework it with `/review-stories`; `kataster staffellauf answers` does not resume it."
        : `\`kataster staffellauf retry ${s.id}\` starts it again; \`kataster staffellauf answers\` does not.`;
      return `- ${code(s.id)} – blocked (${s.blocked!.kind}): ${oneLine(s.blocked!.detail)}. ${after}`;
    });
}

/**
 * The whole document. `typed` is what stands after `**Answer:**` in the document that exists, by question ID; a question
 * that is applied is one line, without a place to type.
 */
export function renderQuestions(store: QuestionStore, run: Pick<RunState, "stories">, typed: ReadonlyMap<string, string>, generatedAt: string): string {
  const open = openQuestions(store);
  const done = store.questions.filter((q) => q.appliedAt !== null).sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)));
  const talk = open.filter((q) => {
    const classified = classifyAnswer(typed.get(q.id) ?? "", q);
    return classified !== null && "form" in classified && classified.form === "talk";
  }).length;
  const blocked = withoutQuestion(store, run);
  return [
    "---",
    "kataster: story-questions",
    "version: 1",
    `run: ${store.run}`,
    `generated: ${generatedAt}`,
    `open: ${open.length - talk}`,
    `talk: ${talk}`,
    `applied: ${done.length}`,
    "---",
    "",
    `# Questions – run ${store.run}`,
    "",
    "- Write after **Answer:** – nothing else in this file is read, and everything else is regenerated.",
    "- `ok` accepts the recommendation. A letter (`B`) picks that option. Anything else is your own answer.",
    "- `talk` (with a note if you like) leaves the question open.",
    "- Empty stays open. Questions that block a story come first; a story goes on when all of them are answered.",
    `- Then run \`kataster staffellauf answers ${store.run}\` in a terminal of your own. It can run as often as you like.`,
    "",
    "## Open",
    "",
    ...(open.length ? open.flatMap((q) => questionBlock(q, run.stories[q.story], typed.get(q.id))) : ["Nothing is open.", ""]),
    ...(blocked.length ? ["## Blocked without a question", "", ...blocked, ""] : []),
    "## Applied",
    "",
    ...(done.length
      ? done.map((q) => `- ${q.id} · story ${code(q.story)} – ${oneLine(q.question)} → ${oneLine(q.answer ?? "")}${q.continuedIn ? ` · continued in run ${q.continuedIn}` : ""}`)
      : ["None yet."]),
    "",
  ].join("\n");
}

export interface Written {
  path: string;
  store: QuestionStore;
  /** What could not be kept or read; for the terminal. */
  warnings: string[];
}

/** What the user typed, by ID; empty lines are not typed. */
export function readTyped(path: string): { typed: Map<string, string>; errors: string[] } {
  if (!existsSync(path)) return { typed: new Map(), errors: [] };
  const { answers, errors } = parseAnswers(readFileSync(path, "utf8"));
  return { typed: new Map([...answers].filter(([, text]) => text !== "")), errors };
}

/**
 * Brings the store up to the state and writes the document again, keeping what was typed. A run that asks nothing and has
 * no blocked story gets no file. A document that cannot be read as a whole is copied aside before it is replaced.
 * `restore` puts answers back that an earlier write had moved to "Applied" (an application that is taken back).
 */
export function writeQuestions(root: string, store: Store, run: RunState, now: Date, restore: ReadonlyMap<string, string> = new Map()): Written | null {
  const path = questionsDocPath(root, run.run);
  const at = now.toISOString();
  const existing = store.readQuestions();
  const asks = Object.values(run.stories).some((s) => s.phase === "blocked" || candidatesOf(s).length > 0);
  if (!existing && !asks) return null;
  const questions = store.updateQuestions((q) => syncQuestions(q, run, at));
  const { typed, errors } = readTyped(path);
  const warnings: string[] = [];
  if (errors.length) {
    const aside = path.replace(/\.md$/, ".previous.md");
    copyFileSync(path, aside);
    warnings.push(`${path} could not be read as a whole (${errors.join("; ")}) – the old one is kept as ${aside}`);
  }
  const known = new Set(questions.questions.map((q) => q.id));
  const lost = [...typed.keys()].filter((id) => !known.has(id));
  if (lost.length) {
    const aside = path.replace(/\.md$/, ".previous.md");
    copyFileSync(path, aside);
    warnings.push(`${path} holds answers to ${lost.join(", ")}, which the run does not ask – the old one is kept as ${aside}`);
  }
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, renderQuestions(questions, run, new Map([...typed, ...restore]), at), "utf8");
  renameSync(temp, path);
  return { path, store: questions, warnings };
}

// --------------------------------------------------------------------------
// OPEN_QUESTIONS.md
// --------------------------------------------------------------------------
export interface OpenQuestionRow {
  story: string;
  question: string;
  askedAt: string;
  answer: string;
}

const cell = (text: string): string => oneLine(text).replace(/\|/g, "\\|");

export const row = (r: OpenQuestionRow): string => `| ${r.story} | ${cell(r.question)} | ${r.askedAt.slice(0, 10)} | ${cell(r.answer)} |`;

const HEADER = "# Open questions\n\n| Story/artifact | Question | Since | Answer |\n|---|---|---|---|\n";

const isRow = (line: string): boolean => line.trimStart().startsWith("|");
const isRule = (line: string): boolean => /^\s*\|[\s:|-]+\|\s*$/.test(line);
/** The row the template starts with: every cell is a dash or empty. */
const isPlaceholder = (line: string): boolean => isRow(line) && line.split("|").slice(1, -1).every((c) => /^\s*[–—-]?\s*$/.test(c));

/** The file with the rows added to its first table; a row that is there already is not added again. */
export function withRows(text: string, rows: readonly OpenQuestionRow[]): string {
  const lines = (text.trim() ? text : HEADER).replaceAll("\r\n", "\n").replace(/\n+$/, "").split("\n");
  const fresh = [...new Set(rows.map(row))].filter((r) => !lines.includes(r));
  if (!fresh.length) return text;
  const rule = lines.findIndex((line, i) => isRule(line) && i > 0 && isRow(lines[i - 1]));
  if (rule < 0) return `${[...lines, "", ...HEADER.split("\n").slice(2, 4), ...fresh].join("\n")}\n`;
  let end = rule + 1;
  while (end < lines.length && isRow(lines[end])) end += 1;
  const kept = lines.slice(rule + 1, end).filter((line) => !isPlaceholder(line));
  return `${[...lines.slice(0, rule + 1), ...kept, ...fresh, ...lines.slice(end)].join("\n")}\n`;
}

/** Writes the rows into `OPEN_QUESTIONS.md` of a worktree; true when the file changed. Throws when it cannot be written. */
export function addOpenQuestions(worktree: string, rows: readonly OpenQuestionRow[]): boolean {
  if (!rows.length) return false;
  const file = join(worktree, OPEN_QUESTIONS_FILE);
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const after = withRows(before, rows);
  if (after === before) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, after, "utf8");
  return true;
}
