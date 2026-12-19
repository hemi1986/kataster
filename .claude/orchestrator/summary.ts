/**
 * The summary of a run (plan T11): `<run>/summary.md`, and the text of the pull request. A pure function – the state and
 * a few facts go in, Markdown comes out; nothing here reads a file, a clock or the environment. `finish.ts` gathers the
 * facts, redacts the text (`lib/redact.ts`) and writes it.
 *
 * Empty sections are left out. Every note of a story lands in a section – the ones whose prefix is known are sorted
 * by it, the rest stands under *Other notes* – so nothing a step left is lost. Whatever a model wrote is one line, with
 * `@name` and `#12` made harmless: a pull request must not notify a stranger or close an issue.
 */
import { cachedTokens, uncachedTokens, withoutFixRound } from "../lib/metrics.ts";
import type { Waiting } from "./scheduler.ts";
import type { ReviewRecord, RunState, StepRecord, StoryRun } from "./types.ts";

/** GitHub takes 65 536 characters in the body of a pull request; above this the pull request gets a shortened text. */
export const PR_BODY_MAX = 60_000;

const ZERO_WIDTH_SPACE = "​";

/** What the summary needs besides the state. */
export interface SummaryFacts {
  /** The final check of the integration branch; null when it did not run (no story was merged). */
  verify: { ok: boolean; summary: string } | null;
  /** Test files the check of the base found flaky (`base-verify` in `log.jsonl`). */
  baseFlaky: string[];
  /** Test files the final check found flaky. */
  finalFlaky: string[];
  /** Why nothing was pushed or opened, one line each (no `origin`, `--no-push`, no `gh`). */
  delivery: string[];
  /** `backlog.provider` of the profile. */
  tracker: string | null;
  /** Why the run ended. */
  stop: { reason: string; detail: string } | null;
  /** Ready stories that wait for a blocked or a held story (`waitingStories`); absent: none. */
  waiting?: Waiting[];
  /** The run's directory relative to the checkout: where `proposals/…` lies. */
  runDir?: string;
}

// --------------------------------------------------------------------------
// Text of a model
// --------------------------------------------------------------------------
/** One line: line breaks and runs of white space become one space. */
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * `@name` and `#12` with a zero-width space after the sign: GitHub notifies the one and links (or, after a keyword,
 * closes) the other. An `@` inside an address (`a@b.example`) is no mention and stays – the redaction needs it to find the address.
 */
export function neutralize(text: string): string {
  return text.replace(/(?<![A-Za-z0-9_.%+-])@(?=[A-Za-z0-9])/g, `@${ZERO_WIDTH_SPACE}`).replace(/#(?=\d)/g, `#${ZERO_WIDTH_SPACE}`);
}

/** What a model wrote, safe for a line of the summary. */
export const free = (text: string): string => neutralize(oneLine(text));

// --------------------------------------------------------------------------
// Notes
// --------------------------------------------------------------------------
export type NoteKind = "minor" | "accepted" | "question-noted" | "unproven" | "flaky" | "refused" | "open-question" | "outside-touches" | "other";

/** The note of the driver on files outside a story's `touches`; a story has at most one. */
export const OUTSIDE_TOUCHES = "changed outside touches: ";

/** The prefixes the steps and the machine give a note (`machine.ts`, `driver.ts`); anything else is `other`. */
const NOTE_PREFIXES: [string, NoteKind][] = [
  ["minor ", "minor"],
  ["accepted by the user: ", "accepted"],
  ["question noted: ", "question-noted"],
  ["criterion proven by a note only: ", "unproven"],
  ["flaky: ", "flaky"],
  ["the harness refused: ", "refused"],
  ["open question (", "open-question"],
  [OUTSIDE_TOUCHES, "outside-touches"],
];

/** The kind of a note and the note without its prefix (the section says what it is; an open question keeps its kind). */
export function classifyNote(note: string): { kind: NoteKind; text: string } {
  for (const [prefix, kind] of NOTE_PREFIXES) {
    if (note.startsWith(prefix)) return { kind, text: kind === "open-question" ? note : note.slice(prefix.length) };
  }
  return { kind: "other", text: note };
}

// --------------------------------------------------------------------------
// Numbers
// --------------------------------------------------------------------------
/** How long, for a person: `42 s`, `3 min 05 s`, `1 h 02 min`. */
export function duration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min ${String(total % 60).padStart(2, "0")} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

const count = (n: number): string => n.toLocaleString("en-US");
const money = (usd: number): string => `$${usd.toFixed(2)}`;

interface Row { passes: number; ms: number; uncached: number; cached: number; costUsd: number; priced: number; unpriced: number }
const emptyRow = (): Row => ({ passes: 0, ms: 0, uncached: 0, cached: 0, costUsd: 0, priced: 0, unpriced: 0 });

/** A step that used tokens and has no price (`costUsd` is null, or 0 although tokens were used) – never "$0". */
function addStep(row: Row, step: StepRecord): void {
  row.passes += 1;
  row.ms += step.ms;
  const u = step.usage;
  if (!u) return;
  const tokens = { input: u.input, output: u.output, reasoning: 0, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cacheWrite1h: 0 };
  row.uncached += uncachedTokens(tokens);
  row.cached += cachedTokens(tokens);
  const used = u.input + u.output + u.cacheRead + u.cacheWrite > 0;
  if (!used) return;
  if (u.costUsd === null || u.costUsd === 0) row.unpriced += 1;
  else {
    row.priced += 1;
    row.costUsd += u.costUsd;
  }
}

function addRow(into: Row, row: Row): void {
  for (const key of Object.keys(into) as (keyof Row)[]) into[key] += row[key];
}

/** The cost of a row: the sum, `no price`, or the sum of the priced part with a note on the rest. */
export function costCell(row: Pick<Row, "costUsd" | "priced" | "unpriced">): string {
  if (!row.priced && !row.unpriced) return "–";
  if (!row.priced) return "no price";
  if (!row.unpriced) return money(row.costUsd);
  return `${money(row.costUsd)} + ${row.unpriced} ${row.unpriced === 1 ? "step" : "steps"} without a price`;
}

const STEP_ORDER = ["implement", "code-reviewer", "acceptance-tester", "gates", "merge"];

/** Rows per story and step, and the total; the story's rows follow the order of its steps' kinds. */
function usageRows(run: RunState): { story: string; step: string; row: Row }[] {
  const out: { story: string; step: string; row: Row }[] = [];
  for (const story of Object.values(run.stories)) {
    const byStep = new Map<string, Row>();
    for (const step of story.steps) {
      const row = byStep.get(step.step) ?? emptyRow();
      addStep(row, step);
      byStep.set(step.step, row);
    }
    for (const name of [...STEP_ORDER, ...[...byStep.keys()].filter((k) => !STEP_ORDER.includes(k))]) {
      const row = byStep.get(name);
      if (row) out.push({ story: story.id, step: name, row });
    }
  }
  return out;
}

// --------------------------------------------------------------------------
// Sections
// --------------------------------------------------------------------------
const norm = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

/** The merged stories in which no implement step needed a fix round (`round` of the step – `fixRounds` is reset by an answer). */
export function firstPass(run: Pick<RunState, "stories">): { first: number; merged: number } {
  const merged = Object.values(run.stories).filter((s) => s.phase === "done");
  const first = merged.filter((s) => withoutFixRound(s.steps));
  return { first: first.length, merged: merged.length };
}

interface Question { story: string; kind: string; source: string; text: string; blocks: boolean }

/**
 * The open questions of blocked stories (what the builder asked) and the `domain` and `product` questions of every
 * review record of every story, merged ones too: the review file shows only the last round. The same text of the same
 * reviewer (case and spaces aside) is one question; similar ones are not merged.
 */
export function questionsOf(run: Pick<RunState, "stories">): Question[] {
  const out: Question[] = [];
  const seen = new Set<string>();
  for (const story of Object.values(run.stories)) {
    // What the user has answered is no open question any more.
    const answered = new Set((story.answered ?? []).map((a) => norm(a.question)));
    for (const note of story.notes) {
      const { kind, text } = classifyNote(note);
      if (kind !== "open-question") continue;
      const m = /^open question \(([^)]*)\): ([\s\S]*)$/.exec(text);
      if (answered.has(norm(m?.[2] ?? text))) continue;
      out.push({ story: story.id, kind: m?.[1] ?? "?", source: "builder", text: m?.[2] ?? text, blocks: story.phase === "blocked" });
    }
    const top = Math.max(0, ...story.reviews.map((r) => r.round));
    for (const record of story.reviews as ReviewRecord[]) {
      for (const q of record.questions) {
        if (q.kind !== "domain" && q.kind !== "product") continue;
        if (answered.has(norm(q.question))) continue;
        const key = `${story.id}|${record.agent}|${norm(q.question)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ story: story.id, kind: q.kind, source: record.agent, text: q.question, blocks: story.phase === "blocked" && record.verdict === "block" && record.round === top });
      }
    }
  }
  return [...out.filter((q) => q.blocks), ...out.filter((q) => !q.blocks)];
}

const list = (lines: string[]): string => lines.join("\n");
const section = (heading: string, body: string[]): string => (body.length ? `## ${heading}\n\n${list(body)}\n` : "");

/** The text of the summary. The first line says so when the final check is red. */
export function renderSummary(run: RunState, facts: SummaryFacts): string {
  const stories = Object.values(run.stories);
  const done = stories.filter((s) => s.phase === "done");
  const open = stories.filter((s) => s.phase !== "done");
  const index = new Map(stories.map((s, i) => [s.id, i]));
  const title = (s: Pick<StoryRun, "id" | "title">): string => `${s.id} – ${free(s.title)}`;
  const parts: string[] = [];

  if (facts.verify && !facts.verify.ok) {
    parts.push(`**The final check of \`${run.integrationBranch}\` is red (${free(facts.verify.summary)}) – the pull request is a draft. Do not merge before it is green.**\n`);
  }
  const status = [
    `# Staffellauf ${run.run}`,
    "",
    `Branch \`${run.integrationBranch}\` from \`${run.base}\` · harness ${run.harness} · ${done.length} of ${stories.length} ${stories.length === 1 ? "story" : "stories"} merged${open.length ? `, ${open.length} not` : ""}.`,
  ];
  if (facts.stop) status.push("", `The run ended with \`${facts.stop.reason}\`: ${free(facts.stop.detail)}`);
  if (facts.verify?.ok) status.push("", "The final check of the integration branch (`verify.ts`, no reuse of an earlier run) is green.");
  if (!facts.verify && done.length === 0) status.push("", "No story was merged: nothing was checked, pushed or opened.");
  for (const line of facts.delivery) status.push("", free(line));
  parts.push(`${list(status)}\n`);

  // ---- stories ---------------------------------------------------------------
  const first = firstPass(run);
  parts.push(section("Merged stories", done.length
    ? [...done.map((s) => `- ${title(s)} (${s.mergeCommit ? `merge \`${s.mergeCommit.slice(0, 10)}\`` : "merged"}, ${s.lane} lane${s.laneRaised ? `, raised: ${free(s.laneRaised)}` : ""})`), "", `first pass: ${first.first} of ${first.merged} merged stories`]
    : []));
  parts.push(section("Stories not merged", open.map((s) => {
    const why = s.blocked ? `blocked (${s.blocked.kind}): ${free(s.blocked.detail)}` : `left in phase ${s.phase}`;
    return `- ${title(s)} – ${why}${s.branch ? ` – branch \`${s.branch}\`` : ""}${s.blocked?.kind === "spec" ? " – send it back with `/review-stories`" : ""}`;
  })));

  parts.push(section("Waiting", (facts.waiting ?? []).map((w) => `- ${w.id} – ${free(w.title)} – ${free(w.why)}`)));

  // ---- proposed changes ---------------------------------------------------------
  const proposed = stories.filter((s) => s.proposals?.length);
  parts.push(section("Proposed changes – apply them before you merge", proposed.length
    ? [
      "A builder changed files that are not a builder's to change. They were taken off the story branches and are in none of the merges above – each patch is the user's to apply to the integration branch, then commit and push:",
      "",
      ...proposed.flatMap((s) => (s.proposals ?? []).map((p) => `- ${s.id} – ${p.paths.map((x) => `\`${x}\``).join(", ")} – patch \`${facts.runDir ? `${facts.runDir}/` : ""}${p.file}\``)),
      "",
      `\`git -C <integration worktree> apply --3way --index <patch>\` (the worktree of \`${run.integrationBranch}\`)`,
    ]
    : []));

  // ---- questions -------------------------------------------------------------
  const questions = questionsOf(run);
  parts.push(section("Open questions", questions.map((q) => `- **${q.story}** · ${q.kind} · ${q.source}${q.blocks ? " · blocks the story" : ""}: ${free(q.text)}`)));

  // ---- decisions -------------------------------------------------------------
  const decided = stories.filter((s) => s.decisions.length);
  parts.push(section("Decisions made with a default", decided.length
    ? [
      "Per story, in the order of the passes. Where two decisions of a story contradict each other, the later one counts.",
      "",
      ...decided.flatMap((s) => [`**${title(s)}**`, "", ...s.decisions.map((d) => `- ${free(d.question)} → ${free(d.decision)} (${free(d.why)})`), ""]).slice(0, -1),
    ]
    : []));

  // ---- interactions ------------------------------------------------------------
  let later = 0;
  const found: string[] = [];
  for (const s of stories) {
    for (const i of s.interactions ?? []) {
      const about = run.stories[i.story];
      // Built after the one that reported it, and done: its builder had the line in the prompt (`siblingFindings`).
      if (about && about.phase === "done" && (index.get(about.id) ?? 0) > (index.get(s.id) ?? 0)) later += 1;
      else found.push(`- ${s.id} about ${i.story}: ${free(i.effect)}`);
    }
  }
  if (later) found.push(...(found.length ? [""] : []), `${later} more ${later === 1 ? "was" : "were"} about ${later === 1 ? "a story" : "stories"} built later in this run – ${later === 1 ? "its builder" : "their builders"} had ${later === 1 ? "it" : "them"} in the prompt.`);
  parts.push(section("Interactions found – take each into the domain model or a feature spec, or drop it", found));

  // ---- notes -------------------------------------------------------------------
  const byKind = new Map<NoteKind, { story: string; text: string }[]>();
  for (const s of stories) {
    for (const note of s.notes) {
      const { kind, text } = classifyNote(note);
      if (kind === "open-question") continue;
      byKind.set(kind, [...(byKind.get(kind) ?? []), { story: s.id, text }]);
    }
  }
  const lines = (kind: NoteKind): string[] => (byKind.get(kind) ?? []).map((n) => `- ${n.story}: ${free(n.text)}`);
  parts.push(section("Findings accepted by the user", lines("accepted")));
  parts.push(section("Minors noted", lines("minor")));
  parts.push(section("Questions noted with the reviewer's recommendation", lines("question-noted")));
  parts.push(section("Criteria proven by a note only", lines("unproven")));

  const flaky = new Map<string, string[]>();
  const wobbles = (file: string, where: string): void => void flaky.set(file, [...new Set([...(flaky.get(file) ?? []), where])]);
  for (const f of facts.baseFlaky) wobbles(f, "base check");
  for (const n of byKind.get("flaky") ?? []) wobbles(n.text, n.story);
  for (const f of facts.finalFlaky) wobbles(f, "final check");
  parts.push(section("Flaky tests", [...flaky].map(([file, where]) => `- ${free(file)} (${where.join(", ")})`)));

  const refused = new Map<string, string[]>();
  for (const n of byKind.get("refused") ?? []) refused.set(n.text, [...new Set([...(refused.get(n.text) ?? []), n.story])]);
  parts.push(section("Refused commands – candidates for new allow rules", [...refused].map(([text, who]) => `- ${free(text)} (${who.join(", ")})`)));
  parts.push(section("Changed outside `touches` – planning only, nothing was held back", lines("outside-touches")));
  parts.push(section("Other notes", lines("other")));

  // ---- terms and ADRs ------------------------------------------------------------
  parts.push(section("New terms and ADR proposals", [
    ...stories.flatMap((s) => s.newTerms.map((t) => `- term **${free(t.term)}** (${s.id}): ${free(t.meaning)}`)),
    ...stories.flatMap((s) => s.adrProposals.map((a) => `- ADR proposal **${free(a.title)}** (${s.id}): ${free(a.why)}`)),
  ]));

  // ---- time, tokens, cost ----------------------------------------------------------
  const rows = usageRows(run);
  if (rows.length) {
    const total = emptyRow();
    for (const r of rows) addRow(total, r.row);
    parts.push(section("Time, tokens and cost", [
      "| Story | Step | Passes | Time | Uncached tokens | Cached tokens | Cost |",
      "|---|---|---:|---:|---:|---:|---:|",
      ...rows.map(({ story, step, row }) => `| ${story} | ${step} | ${row.passes} | ${duration(row.ms)} | ${count(row.uncached)} | ${count(row.cached)} | ${costCell(row)} |`),
      `| **Total** | | ${total.passes} | ${duration(total.ms)} | ${count(total.uncached)} | ${count(total.cached)} | ${costCell(total)} |`,
      "",
      "A step that used tokens and has no price counts as `no price`, never as $0. Cached tokens are cache reads.",
    ]));
  }

  if (facts.tracker === "jira") {
    parts.push(section("Tracker", ["The tracker is Jira: the run wrote no status there. Run `/backlog push` to bring the finished stories over."]));
  }
  return `${parts.filter(Boolean).join("\n").trimEnd()}\n`;
}

// --------------------------------------------------------------------------
// The pull request
// --------------------------------------------------------------------------
/** `Staffellauf <run>: <n> stories` – n counts the merged ones. */
export function prTitle(run: Pick<RunState, "run" | "stories">): string {
  const n = Object.values(run.stories).filter((s) => s.phase === "done").length;
  return `Staffellauf ${run.run}: ${n} ${n === 1 ? "story" : "stories"}`;
}

/** The body of the pull request: the whole text, or – above `max` – the part up to a line boundary, with a note where the rest is. */
export function prBody(text: string, where: string, max = PR_BODY_MAX): { body: string; cut: boolean } {
  if (text.length <= max) return { body: text, cut: false };
  const note = `\n\n_The summary is longer than GitHub takes in a pull request and is cut here. The whole text is in \`${where}\` of the checkout that ran it._\n`;
  const room = max - note.length;
  const at = text.lastIndexOf("\n", room);
  return { body: `${text.slice(0, at > 0 ? at : room).trimEnd()}${note}`, cut: true };
}
