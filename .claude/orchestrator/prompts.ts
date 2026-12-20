/**
 * The prompts of the LLM steps (plan 5.9). A prompt is Markdown in English, put together from parts in a fixed order;
 * every part is a pure function that takes text and returns text. What has to be read from the worktree (the context
 * pack, the diff, the state of the branch) is gathered by `step.ts` and arrives here as `PromptFacts`.
 *
 *                   build, resume, answers     gates, findings, conflict       review
 *                   (and a fresh session)      (same session)
 *   task            yes                        yes                             yes
 *   rules           build.md                   –                               review.md
 *   commands        yes (if any)               –                               –
 *   context pack    yes                        –                               yes
 *   found by others yes (if any)               –                               yes (if any)
 *   already reported –                         –                               yes (if any)
 *   decided by user yes (if any)               –                               yes (if any)
 *   set aside       yes (if any)               yes (if any)                    yes (if any)
 *   files           yes                        –                               –
 *   state           resume, answers, fresh     –                               yes
 *   detail          answers (and the order)    yes                             –
 *   diff            –                          –                               yes
 *   earlier         –                          –                               re-review (and the changes since)
 *   output          yes                        yes                             yes
 *
 * A builder whose session is gone or was never opened gets the full prompt for every order; a review always starts a
 * new session. The two paragraphs on defaults and merge blockers in `prompts/build.md` are those of `WORKER.md`
 * (a test holds them equal) – the builder of a run and the worker of a marathon follow one rule.
 */
import { readFileSync } from "node:fs";
import { norm } from "./questions.ts";
import type { HarnessName, Interaction, ReviewerName, SiblingFinding, WorkOrder } from "./types.ts";
import type { AnsweredQuestion, Finding, GateResult, ImplementOutput, ProjectCommands } from "./types.ts";

/** The most files of `touches` a prompt names. */
export const MAX_FILES = 80;
/** The most findings of other stories a prompt names; the rest is a number. */
export const MAX_SIBLINGS = 20;
/** A diff longer than this is replaced by its `--stat` and the command that prints it. */
export const MAX_DIFF = 120_000;

export interface Brief { id: string; title: string }

/** What a full prompt is made of; everything is text or a list of text, gathered by the caller. */
export interface PromptFacts extends Brief {
  /** The integration branch the story is measured against. */
  base: string;
  /** `build.md` or `review.md`. */
  rules: string;
  /** The project's commands as the worktree has them (`probe.ts commands`) – for a builder. */
  commands?: ProjectCommands;
  /** The output of `story-context.ts`. */
  contextPack: string;
  /** Files that match `touches` and exist, at most MAX_FILES. */
  touched: string[];
  /** What builders and reviewers of the other stories of the same feature found (`siblingFindings`); all of it, the part cuts. */
  fromSiblings: SiblingFinding[];
  /** What the story's builder and reviewers already reported about other stories – named to a reviewer. */
  reported?: Interaction[];
  /** Source files the story affects that have no test (`characterize.ts`). */
  untested: string[];
  /** `git log --oneline <base>..HEAD`. */
  log: string;
  /** `git status --short`. */
  status: string;
  diff: DiffFacts;
  /** A re-review: the diff since the reviewer's last review, when it can be shown (see `fixDiffPart`). */
  fixDiff?: string;
  /** What the user has answered about this story (`decidedAnswers`). */
  decided: AnsweredQuestion[];
  /** What was set aside for the user in earlier rounds (`proposals.ts`), with the patch text; empty when nothing. */
  aside?: AsideFact[];
}

/** One patch of changes that were taken off the branch for the user. `patch` is null when the file cannot be read. */
export interface AsideFact { paths: string[]; patch: string | null }

/** The whole diff, or – when it is too long – its summary and the command that prints it. */
export type DiffFacts = { kind: "full"; text: string } | { kind: "stat"; stat: string; command: string };

/** An earlier finding of a reviewer and what the builder said about it (null: nothing yet). */
export interface PreviousFinding { finding: Finding; says: { action: string; note: string } | null }

/** The directories of the story that never belong to a review. */
export const DIFF_EXCLUDES = ["docs/reviews", "docs/stories/metrics"] as const;

// --------------------------------------------------------------------------
// Parts
// --------------------------------------------------------------------------
const section = (heading: string, body: string): string => `## ${heading}\n\n${body.trimEnd()}\n`;

/** A fenced block whose fence is longer than any run of backticks inside it. */
export function fence(text: string, lang = ""): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const bar = "`".repeat(longest + 1);
  return `${bar}${lang}\n${text.trimEnd()}\n${bar}`;
}

const where = (f: Finding): string => `${f.file}${f.line === null ? "" : `:${f.line}`}`;
const tags = (f: Finding): string =>
  [f.severity, f.mergeBlocker ? `merge-blocker: ${f.mergeBlocker}` : "", f.severity === "minor" && f.fixNow ? "fix now" : "", f.stillOpen ? "still open" : ""]
    .filter(Boolean)
    .join(" · ");

/** One sentence and the story ID. */
export function taskPart(order: WorkOrder["kind"] | ReviewerName | "re-review", brief: Brief): string {
  const story = `${brief.id} – ${brief.title}`;
  const sentence: Record<string, string> = {
    build: `Build story ${story}: implement all of it on the branch you are in, test-first, and commit the work.`,
    resume: `Continue story ${story}: an earlier pass was cut off. Look at the state below, finish what is missing and commit it.`,
    answers: `Continue story ${story}: the questions that blocked it are answered below. Apply the answers, finish the story and commit it.`,
    gates: `Fix story ${story}: the checks after your last pass found the problems below. Fix exactly these and commit.`,
    findings: `Fix story ${story}: a review found the findings below. Fix exactly these – no others – and commit.`,
    conflict: `Resolve the merge conflict of story ${story}: the integration branch moved on and conflicts with your work.`,
    "code-reviewer": `Review story ${story} as the code reviewer.`,
    "acceptance-tester": `Review story ${story} as the acceptance tester.`,
    "re-review": `Re-review story ${story}: the findings below were to be fixed.`,
  };
  return section("Task", sentence[order] ?? `Work on story ${story}.`);
}

export const rulesPart = (rules: string): string => section("Rules", rules);

/** The forms in which a builder runs the project's checks; nothing when the profile names none. */
export function commandsPart(commands: ProjectCommands | undefined): string {
  const { test, testFile, typecheck, lint } = commands ?? {};
  const rows: string[] = [];
  if (test) rows.push(`- All tests: \`${test}\` – the whole suite is the orchestrator's gate, not yours${testFile ? "" : "; give it the files you are working on, the way its tool takes them"}`);
  if (testFile) rows.push(`- One test file: \`${testFile.includes("{file}") ? testFile : `${testFile} {file}`}\` – \`{file}\` is the path of the test file`);
  if (typecheck) rows.push(`- Type check: \`${typecheck}\``);
  if (lint) rows.push(`- Lint: \`${lint}\``);
  if (!rows.length) return "";
  return section("Commands", `Run them in exactly these forms, with nothing before or behind them:\n\n${rows.join("\n")}`);
}

export const contextPart = (pack: string): string => section("Context pack", pack);

/** One line to an entry: line breaks and runs of spaces in the text become one space. The state keeps the text as written. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** What the builders and reviewers of the feature's other stories reported, in this run or before; nothing when there is nothing. */
export function siblingsPart(found: readonly SiblingFinding[] | undefined): string {
  if (!found?.length) return "";
  const shown = found.slice(0, MAX_SIBLINGS);
  const rows = shown.map((f) => `- ${f.from} about ${f.story}: ${oneLine(f.effect)}`);
  if (found.length > shown.length) rows.push(`- … ${found.length - shown.length} more`);
  return section(
    "Found by other stories of the feature",
    `${rows.join("\n")}\n\nReports of the builders and reviewers of those stories, from this run or an earlier one in this checkout, not decisions: check them against the code. They change neither the story nor a documented rule.`,
  );
}

/** What this story already reported about others, for a reviewer: its session is fresh and would report it again. */
export function reportedPart(reported: readonly Interaction[] | undefined): string {
  if (!reported?.length) return "";
  const shown = reported.slice(0, MAX_SIBLINGS);
  const rows = shown.map((i) => `- about ${i.story}: ${oneLine(i.effect)}`);
  if (reported.length > shown.length) rows.push(`- … ${reported.length - shown.length} more`);
  return section("Already reported about other stories", `${rows.join("\n")}\n\nThese are kept. Put into \`interactions\` only what is missing here or wrong here.`);
}

/** The user's answers as they count now: per question text the last one. */
export function decidedAnswers(answered: readonly AnsweredQuestion[] | undefined): AnsweredQuestion[] {
  const byQuestion = new Map<string, AnsweredQuestion>();
  for (const { id, question, answer } of answered ?? []) byQuestion.set(norm(question), { id, question, answer });
  return [...byQuestion.values()];
}

const DECIDED_FOR_BUILDER = "These decisions are made and stand above the story text where they differ. Build to them; do not ask them again. A finding the user accepted is not to be fixed. A merge blocker is always fixed.";
const DECIDED_FOR_REVIEWER = "These decisions are made and stand above the story text where they differ. Do not ask them again and do not report work that follows them. A finding the user accepted is not reported again. A merge blocker is always reported.";

/** What the user decided about this story; no question ID – a new run counts them anew. Nothing when there is nothing. */
export function decidedPart(decided: readonly AnsweredQuestion[] | undefined, closing: string): string {
  if (!decided?.length) return "";
  return section("Decided by the user", `${decided.map((a) => `- ${oneLine(a.question)} → ${oneLine(a.answer)}`).join("\n")}\n\n${closing}`);
}

const ASIDE_FOR_BUILDER = "These changes are not yours to make: they were taken off the branch and kept as a patch for the user, who applies them. They count as done – do not make them again, and do not expect them on the branch. What you build must be green without them. A criterion that asks for them is proven by their path as `file` evidence.";
const ASIDE_FOR_REVIEWER = "These changes were taken off the branch and kept as a patch for the user, who applies them. They count as made: check their text like the rest of the diff, but do not report that they are missing from the branch. A criterion that asks for them is met.";

/** The changes set aside for the user, with their patch; nothing when there are none. */
export function asidePart(aside: readonly AsideFact[] | undefined, who: "builder" | "reviewer"): string {
  if (!aside?.length) return "";
  const blocks = aside.map((a) => `${a.paths.map((p) => `- ${p}`).join("\n")}\n\n${a.patch === null ? "(the patch cannot be read)" : fence(a.patch, "diff")}`);
  return section("Set aside for the user", `${who === "builder" ? ASIDE_FOR_BUILDER : ASIDE_FOR_REVIEWER}\n\n${blocks.join("\n\n")}`);
}

/** The questions an order already names under "Answers". */
const namedByOrder = (order: WorkOrder): Set<string> =>
  new Set((order.kind === "answers" || order.kind === "conflict" ? (order.answers ?? []) : []).map((a) => norm(a.question)));

export function filesPart(touched: readonly string[], untested: readonly string[]): string {
  const shown = touched.slice(0, MAX_FILES);
  const lines = [
    shown.length
      ? `Files the story is expected to touch (a planning aid, not a specification):\n${shown.map((f) => `- ${f}`).join("\n")}${touched.length > shown.length ? `\n- … ${touched.length - shown.length} more` : ""}`
      : "No existing file is named for this story.",
    untested.length
      ? `Source files the story affects that have no test yet – pin their behaviour with a characterization test before you change them:\n${untested.map((f) => `- ${f}`).join("\n")}`
      : "",
  ];
  return section("Files", lines.filter(Boolean).join("\n\n"));
}

export function statePart(base: string, log: string, status: string): string {
  const commits = log.trim() ? fence(log.trim()) : "No commit on the branch yet.";
  const tree = status.trim() ? fence(status.trimEnd()) : "The working tree is clean.";
  return section("State of the branch", `Commits since \`${base}\`:\n\n${commits}\n\nWorking tree (\`git status --short\`):\n\n${tree}`);
}

const findingLine = (f: Finding): string =>
  `- **${f.id}** (${tags(f)}) \`${where(f)}\` – ${f.finding}\n  Suggested direction: ${f.suggestion}${f.source ? `\n  Source: ${f.source}` : ""}`;

const answersPart = (answers: readonly AnsweredQuestion[]): string => {
  const blocks = answers.map((a) => `### ${a.id} – ${oneLine(a.question)}\n\nAnswer: ${a.answer}`);
  return section("Answers", `${blocks.join("\n\n")}\n\nThese decisions are made. Build to them; do not ask again.`);
};

/** The detail of an order that is not `build`; `resume` has none. */
export function detailPart(order: WorkOrder): string {
  switch (order.kind) {
    case "build":
    case "resume":
      return "";
    case "gates": {
      const blocks = order.failed.map((g: GateResult) => `### ${g.name} – ${g.summary}\n\n${g.excerpt.trim() ? fence(g.excerpt) : "(no output)"}`);
      return section("What the checks found", `${blocks.join("\n\n")}\n\nFix the cause, run the checks that failed, commit. Do not weaken a test to make it green.`);
    }
    case "findings":
      return section(
        "Findings to fix",
        `${order.findings.map(findingLine).join("\n")}\n\nFix every finding above and no others. A minor you were not given is none of your business. Name each ID in \`resolved\` with \`fixed\`, \`skipped\` (with the reason in \`note\`) or \`open\`. A finding with a merge-blocker tag is never \`skipped\`.`,
      );
    case "conflict": {
      const conflict = section(
        "Merge conflict",
        `\`git merge\` of the integration branch stopped with conflicts; the merge is under way in this working tree and the markers are in these files:\n\n${order.files.map((f) => `- ${f}`).join("\n")}\n\nResolve every marker so that the intent of both sides survives, run the tests, stage the files by name and finish the merge with \`git commit --no-edit\`. Do not abort the merge. The rule that a commit message starts with the story ID does not apply to this one commit: \`--no-edit\` keeps the message git made.`,
      );
      return order.answers?.length ? joinParts([answersPart(order.answers), conflict]) : conflict;
    }
    case "answers":
      return joinParts([answersPart(order.answers), order.then ? detailPart(order.then) : ""]);
  }
}

export function diffPart(base: string, diff: DiffFacts): string {
  if (diff.kind === "full") return section(`Diff against ${base}`, diff.text.trim() ? fence(diff.text, "diff") : "The branch has no change against the base yet.");
  return section(
    `Diff against ${base}`,
    `The diff is too long to include (over ${MAX_DIFF.toLocaleString("en-US")} characters). Its summary:\n\n${fence(diff.stat)}\n\nRead it with \`${diff.command}\` – per file when you need a part.`,
  );
}

export function previousPart(previous: readonly PreviousFinding[]): string {
  if (!previous.length) return "";
  const rows = previous.map(({ finding: f, says }) =>
    `${findingLine(f)}\n  The builder says: ${says ? `${says.action}${says.note.trim() ? ` – ${says.note.trim()}` : ""}` : "nothing (not reported)"}`);
  return section("Earlier findings", `${rows.join("\n")}\n\nName the state of every finding above in \`previous\` – \`fixed\` or \`still-open\` – and nothing else there.`);
}

/** Said under the heading, word for word (plan T09, step 6). */
export const FIX_DIFF_NOTE =
  "This is where to look first, not the limit of the review: the whole diff above is still under review, and a new finding outside these changes counts like any other.";

/** What changed since the reviewer's last review. Nothing for a diff that is empty, too long, or no longer a straight line. */
export function fixDiffPart(diff: string | undefined): string {
  if (diff === undefined || !diff.trim() || diff.length > MAX_DIFF) return "";
  return section("Changes since your last review", `${FIX_DIFF_NOTE}\n\n${fence(diff, "diff")}`);
}

// --------------------------------------------------------------------------
// Output
// --------------------------------------------------------------------------
/** The one line that says what belongs in `interactions` – the same words for the builder and the reviewers. */
const INTERACTIONS_FIELD = "- `interactions`: what another story of the feature has to know from this work – each with the `story` (its ID, never the one of this step; one that is not `done` where there is one) and the `effect` in one or two sentences. Three cases always belong here: a case this story leaves to another one; a rule of the model the code does not keep yet because another story builds it; a state the code makes reachable that the command of another story has to respect. General knowledge of the context pack does not need repeating, but that the pack names the rule is no reason to leave out such a case. Empty when there is none, and for a story without a feature.";

const IMPLEMENT_FIELDS = [
  "- `result`: `ready` – everything is built, committed and ticked · `blocked` – a decision is open that you may not take (needs `questions`) · `spec-wrong` – the story itself is wrong (needs `questions`).",
  "- A write the harness refuses on a protected path (`.claude/`, `.git/`, `.vscode/` …) stays refused: do not retry it and do not go around it with the shell – return `blocked` at once with a `technical` question that names each path.",
  "- `summary`: what you did, in one or two sentences – for a reviewer.",
  "- `criteria`: one entry per acceptance criterion of the story. A scenario: `kind: \"test\"`, `ref: \"<test file>#<exact test title>\"`. A checklist item: `kind: \"test\"` the same way, or `kind: \"file\"` with the path of a file you changed; `kind: \"note\"` with the reason only for a chore or task whose item no test can show. `criterion` repeats the scenario or the item – an item that runs over several lines as one text with single spaces, or by its first line when no other item begins the same.",
  "- `resolved`: one entry per finding ID of the task, `action` `fixed`, `skipped` or `open`; empty when the task names no finding.",
  "- `decisions`: every technical detail you decided with a default – `question`, `decision`, `why`.",
  "- `questions`: only with `blocked` or `spec-wrong`. Each has `kind` (`domain`, `product`, `technical`), the `evidence`, the `options` (keys `A`, `B`, … with `answer` and `consequence`) and `recommended` (a key from `options`). Empty with `ready`.",
  "- `newTerms`, `adrProposals`: ideas nobody asked for – a term or a decision you noticed on your own. A change the story or a finding asks for is made in a commit of its own, not proposed here.",
  INTERACTIONS_FIELD,
  "- In a later pass (a fix, an answer, a conflict): `decisions`, `newTerms`, `adrProposals` and `interactions` hold only what this pass adds or changes – what an earlier pass reported is kept.",
  "- `riskFound`: empty, or what the change touches that its lane does not cover (authorization, input handling, a migration, security headers).",
];

const REVIEW_FIELDS = [
  "- `verdict`: `pass`, `fix` or `block`. `fix` needs at least one blocker, major or merge blocker, new or `still-open`; `fixNow` minors alone are a `pass`; `block` needs a question.",
  "- `summary`: the verdict in one or two sentences, and the most important finding.",
  "- `previous`: only in a re-review – one entry per earlier finding ID, `fixed` or `still-open`. Otherwise empty.",
  "- `findings`: only what is new in this review – a finding of the earlier review is named in `previous`, never repeated here. `severity` is `blocker`, `major` or `minor`; `fixNow` is for a minor the builder should fix in this pass; `mergeBlocker` is `security`, `privacy`, `authorization`, `injection`, `server-error` or `rule-bypass`, else `null`. `area`, `file`, `line` (or `null`), `finding`, `source` (what it rests on: a scenario, an ADR, a convention) and `suggestion`.",
  "- `questions`: a decision that is not yours or the builder's – each as described in the rules, with options and a recommended key.",
  `${INTERACTIONS_FIELD} A finding can stand in both lists: in \`findings\` for this story, here for the other one. In a re-review name only what is new.`,
];

/** What the last message has to be. With OpenCode the schema is part of the prompt – there is no option for it. */
export function outputPart(step: "implement" | ReviewerName, harness: HarnessName, schema: Record<string, unknown>): string {
  const fields = step === "implement" ? IMPLEMENT_FIELDS : REVIEW_FIELDS;
  const parts = [
    "Your last message is one JSON object and nothing else – no text around it, no Markdown fence. Every field is required; use an empty list or an empty string where there is nothing to say.",
    fields.join("\n"),
  ];
  if (harness === "opencode") parts.push(`The JSON must match this schema exactly:\n\n${fence(JSON.stringify(schema, null, 2), "json")}`);
  return section("Output", parts.join("\n\n"));
}

// --------------------------------------------------------------------------
// Prompts
// --------------------------------------------------------------------------
const joinParts = (parts: string[]): string => `${parts.filter(Boolean).join("\n")}`;

/** A builder step continues its session for these orders – and gets only the short prompt while the session is there. */
export const SHORT_ORDERS: readonly WorkOrder["kind"][] = ["gates", "findings", "conflict"];

/** True when the prompt of an implement step is the full one: always for `build`, `resume`, `answers`, and for any order without a session. */
export const isFullPrompt = (order: WorkOrder, hasSession: boolean): boolean => !SHORT_ORDERS.includes(order.kind) || !hasSession;

/** The prompt of an implement step. `full` is `isFullPrompt(order, session !== null)`. */
export function implementPrompt(order: WorkOrder, facts: Brief & Partial<PromptFacts>, opts: { harness: HarnessName; schema: Record<string, unknown>; full: boolean }): string {
  const output = outputPart("implement", opts.harness, opts.schema);
  if (!opts.full) return joinParts([taskPart(order.kind, facts), asidePart(facts.aside, "builder"), detailPart(order), output]);
  const f = facts;
  if (f.rules === undefined || f.contextPack === undefined || f.touched === undefined || f.untested === undefined || f.base === undefined || f.log === undefined || f.status === undefined) {
    throw new Error("a full prompt needs rules, contextPack, touched, untested, base, log and status");
  }
  const needsState = order.kind !== "build";
  const named = namedByOrder(order);
  return joinParts([
    taskPart(order.kind, f),
    rulesPart(f.rules),
    commandsPart(f.commands),
    contextPart(f.contextPack),
    siblingsPart(f.fromSiblings),
    filesPart(f.touched, f.untested),
    needsState ? statePart(f.base, f.log, f.status) : "",
    decidedPart(f.decided?.filter((a) => !named.has(norm(a.question))), DECIDED_FOR_BUILDER),
    asidePart(f.aside, "builder"),
    detailPart(order),
    output,
  ]);
}

/** The prompt of a review; `previous` makes it a re-review. */
export function reviewPrompt(agent: ReviewerName, facts: PromptFacts, opts: { harness: HarnessName; schema: Record<string, unknown>; previous: readonly PreviousFinding[] }): string {
  return joinParts([
    taskPart(opts.previous.length ? "re-review" : agent, facts),
    rulesPart(facts.rules),
    contextPart(facts.contextPack),
    siblingsPart(facts.fromSiblings),
    reportedPart(facts.reported),
    decidedPart(facts.decided, DECIDED_FOR_REVIEWER),
    asidePart(facts.aside, "reviewer"),
    statePart(facts.base, facts.log, facts.status),
    diffPart(facts.base, facts.diff),
    previousPart(opts.previous),
    opts.previous.length ? fixDiffPart(facts.fixDiff) : "",
    outputPart(agent, opts.harness, opts.schema),
  ]);
}

/** What goes into the one retry after an answer that failed the schema or the rules: the list of what is wrong. */
export function retryPrompt(errors: readonly string[]): string {
  return [
    "Your last message does not meet the requirements:",
    "",
    ...errors.map((e) => `- ${e}`),
    "",
    "Answer again with the one corrected JSON object and nothing else. Do not repeat your work.",
    "",
  ].join("\n");
}

/** What goes on in the same session after the provider was down: the session has the task and the work so far. */
export function continuePrompt(): string {
  return [
    "The model provider was unavailable for a while and cut your work off. The task has not changed.",
    "",
    "Look at `git status` and at your last steps, go on where you stopped and do not repeat what is done. End with the one",
    "JSON object the task asks for.",
    "",
  ].join("\n");
}

// --------------------------------------------------------------------------
// Rules files
// --------------------------------------------------------------------------
/** `prompts/build.md` or `prompts/review.md`, read from where this module is. */
export function loadRules(name: "build" | "review"): string {
  return readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), "utf8").trimEnd();
}

/** The diff to show: whole while it fits, else the summary and the command. `text` and `stat` come from git. */
export function chooseDiff(text: string, stat: string, command: string): DiffFacts {
  return text.length <= MAX_DIFF ? { kind: "full", text } : { kind: "stat", stat, command };
}

/** The builder's say about each earlier finding, for the re-review prompt. */
export function sayOf(resolved: ImplementOutput["resolved"] | undefined, f: Finding): PreviousFinding["says"] {
  const hit = resolved?.find((r) => r.id === f.id);
  return hit ? { action: hit.action, note: hit.note } : null;
}
