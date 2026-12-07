/**
 * The only writer of the questions of an adopt marathon: the store `docs/domain/adoption/questions-<run>.json` and the
 * document next to it, which a person answers. The decisions are lib/adopt-questions.ts and lib/adopt-marathon.ts;
 * this script reads the facts for them and commits nothing.
 *
 *   merge <slug> [--revise]
 *       Takes up the drafter's report of the claimed slice (with --revise: of a slice marked for revision): runs the
 *       draft gate again, computes from the diff what the slice drafted, reused and built on, writes the store and the
 *       document and moves the claim to its commit. A red gate or a blocked report writes nothing. Merging again
 *       before the commit changes nothing.
 *   render
 *       Renders the document from the store. What is typed after `Answer:` stays.
 *   check
 *       read-only: the document, the store and the discovery files agree
 *   list [--open] [--slice <slug>] [--json]
 *       read-only: the questions by impact – what a drafter of a later slice stands on
 *   show <Q-NNN>
 *       read-only: one question as the document shows it
 *
 * Exit codes: 0 done · 1 refused (the message says what to fix) · 2 usage · 3 the run has to stop.
 *
 * `--caller <id>` is appended by the hooks, never typed: a write from a session that is not the run's orchestrator is
 * refused.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "../../../lib/args.ts";
import * as a from "../../../lib/adopt-marathon.ts";
import * as q from "../../../lib/adopt-questions.ts";
import * as d from "../../../lib/discovery.ts";
import { GAP_REGISTER_FILE, writeGapRegister } from "../../../lib/gaps.ts";
import { gitRaw } from "../../../lib/git.ts";
import * as m from "../../../lib/marathon.ts";

const SCRIPT = "node .claude/skills/adopt/scripts/adopt-questions.ts";
const STATE_SCRIPT = "node .claude/skills/adopt/scripts/adopt-state.ts";
const USAGE = `Usage:
  ${SCRIPT} merge <slug> [--revise]
  ${SCRIPT} render
  ${SCRIPT} check
  ${SCRIPT} list [--open] [--slice <slug>] [--json]
  ${SCRIPT} show <Q-NNN>

  --revise         the report is the revision of a slice that is marked for it
  --open           only the questions nobody has closed
  --slice <slug>   only the questions of this slice

Exit codes: 0 done · 1 refused · 2 usage · 3 the run has to stop.`;

/** The options each command takes, besides `--caller`. */
const COMMANDS: Record<string, string[]> = {
  merge: ["--revise"],
  render: [],
  check: [],
  list: ["--open", "--slice", "--json"],
  show: [],
};
const VALUE_OPTIONS = ["--slice", "--caller"];

const [command, ...rest] = process.argv.slice(2);
if (command === "--help" || command === "-h") {
  console.log(USAGE);
  process.exit(0);
}
const usage = (message: string): never => {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
};
if (!command || !(command in COMMANDS)) usage(command ? `Unknown command: ${command}` : "No command given.");

// Positional words (a slug, a question) are taken out before the strict parser sees the rest.
const words: string[] = [];
const argv: string[] = [];
for (let i = 0; i < rest.length; i += 1) {
  const arg = rest[i];
  if (VALUE_OPTIONS.includes(arg)) argv.push(arg, rest[++i] ?? "");
  else if (arg.startsWith("-")) argv.push(arg);
  else words.push(arg);
}
const args = parseArgs({ usage: USAGE, flags: ["--revise", "--open", "--json"], values: VALUE_OPTIONS }, argv);
for (const option of [...args.flags, ...args.values.keys()]) {
  if (option !== "--caller" && !COMMANDS[command].includes(option)) usage(`${command} takes no ${option}.`);
}

// KATASTER_MARATHON_NOW pins the clock – for tests only.
const iso = (): string => (process.env.KATASTER_MARATHON_NOW ? new Date(process.env.KATASTER_MARATHON_NOW) : new Date()).toISOString();
/** The calling session, as the hooks append it; null when a person runs the script. */
const caller = args.values.get("--caller") || null;

const say = (label: string, text: string): void => console.log(`${label.padEnd(12)} ${text}`);

/** The one positional argument of a command, or none. */
function word(what: string | null, pattern = /./): string {
  const max = what ? 1 : 0;
  if (words.length > max) usage(`Unknown argument: ${words[max]}`);
  if (!what) return "";
  const value = words[0] ?? usage(`${command} needs ${what}.`);
  if (!pattern.test(value)) usage(`'${value}' is not ${what}.`);
  return value;
}
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function loaded(): a.AdoptRunState {
  const state = a.readAdoptState();
  if (!state) throw new m.MarathonError(`No adopt run – \`${STATE_SCRIPT} start-run\` starts one.`);
  return state;
}

const update = <T>(change: (state: a.AdoptRunState) => { state: a.AdoptRunState; out: T }): T =>
  a.updateAdoptState(change, { caller, now: iso() });

function onRunBranch(state: a.AdoptRunState): void {
  const current = m.currentBranch();
  if (current !== state.branch) throw new m.MarathonError(`The checkout is on '${current ?? "?"}', not on the run branch '${state.branch}'.`);
}

function storeOf(state: a.AdoptRunState): q.QuestionStore {
  const store = a.storeOfRun(state);
  if (!store) throw new m.MarathonError(`Run ${state.run} has no question store yet – \`${SCRIPT} merge <slug>\` writes it.`);
  return store;
}

const listed = (lines: string[]): string => `\n  - ${lines.join("\n  - ")}`;

function readText(path: string): string | null {
  const file = join(d.ROOT, path);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

function writeText(path: string, text: string): void {
  const file = join(d.ROOT, path);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, file);
}

/** Two renders of one store differ in their time only; that alone is no reason to write. */
const unstamped = (document: string): string => document.replaceAll("\r\n", "\n").replace(/^generated: .*$/m, "");

/** The document to write for this store, or null when the one there says the same already. Writes nothing. */
function documentFor(run: string, store: q.QuestionStore, model: d.Obj | null): string | null {
  const path = a.questionsPath(run, "md");
  const existing = readText(path);
  let view = store;
  if (existing !== null) {
    const kept = q.keepTyped(store, existing, model);
    if (kept.errors.length) throw new m.MarathonError(`${path} is not overwritten – what is typed there would be lost:${listed(kept.errors)}`);
    view = kept.view;
  }
  const document = q.renderDocument(view, model, iso().replace(/\.\d{3}Z$/, "Z"));
  return existing !== null && unstamped(existing) === unstamped(document) ? null : document;
}

// --------------------------------------------------------------------------
// merge
// --------------------------------------------------------------------------
function readJson(path: string, missing: string): unknown {
  const text = readText(path);
  if (text === null) throw new m.MarathonError(missing);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new m.MarathonError(`${path} is not valid JSON: ${(error as Error).message}`);
  }
}

/** The report kept for this pass while it covers the tree as it is; otherwise the drafter's report file. */
function reportOf(run: string, slug: string, claim: a.AdoptClaim | null): unknown {
  if (claim) {
    const kept = a.readDraftReport(slug);
    if (a.draftReportCovers(kept, run, claim, a.treeDigest(claim.startCommit))) return kept!.report;
  }
  const path = a.workPath(run, slug, "report.json");
  return readJson(path, `There is no report of the drafter: ${path}`);
}

/** The commit a revision stands on, as `revise.json` names it. */
function revisionStart(run: string, slug: string): string {
  const path = a.workPath(run, slug, "revise.json");
  const raw = readJson(path, `${path} is missing – it names the commit the revision stands on.`) as { startCommit?: unknown };
  const commit = typeof raw?.startCommit === "string"
    ? gitRaw(d.ROOT, ["rev-parse", "--verify", "--quiet", `${raw.startCommit}^{commit}`])?.trim()
    : undefined;
  if (!commit) throw new m.MarathonError(`${path} names no commit in \`startCommit\`.`);
  return commit;
}

interface Merged {
  store: q.QuestionStore;
  ripple: q.Ripple | null;
  warnings: string[];
}

function merge(slug: string, revise: boolean): void {
  const merged = update<Merged | null>((state) => {
    // A run that takes no merge at all says so before the checkout is looked at.
    let next = state;
    if (!revise) next = a.applyMergedStore(state, slug);
    else if (state.status !== "running" || state.phase !== "answers") {
      throw new m.MarathonError(`A slice is revised while the answers are applied – \`${STATE_SCRIPT} answers-start\`.`);
    }
    onRunBranch(state);
    const claim = revise ? null : state.claim!;
    const startCommit = claim ? claim.startCommit : revisionStart(state.run, slug);
    if (claim?.phase === "commit" && a.headCommit() !== startCommit && a.storeAt("HEAD", state.run)?.slices[slug]) {
      return { state: next, out: null };
    }

    const { facts, moved } = a.draftFacts({
      run: state.run, branch: state.branch, base: state.base, slug, mode: revise ? "revise" : "draft",
      startCommit, report: reportOf(state.run, slug, claim),
    });
    const park = claim
      ? `\nA draft that cannot be repaired is parked and recorded as failed:\n  git switch -c ${a.parkedBranch(state.branch, slug)} && git add -A && ` +
        `git commit -m "adopt ${slug}: failed draft" && git switch ${state.branch}\n  ${STATE_SCRIPT} slice ${slug} failed --reason "<why>"`
      : "";
    const errors = a.draftErrors(facts);
    if (errors.length) throw new m.MarathonError(`${slug} is not merged, nothing was written – the draft does not pass the gate:${listed(errors)}${park}`);
    const report = facts.report as a.DraftReport;
    if (report.result === "blocked") throw new m.MarathonError(`${slug} is not merged, nothing was written – the drafter is blocked: ${report.reason}${park}`);
    if (revise && !facts.store.slices[slug].revise) throw new m.MarathonError(`${slug} is not marked for revision.`);

    const planned = state.plan?.slices.find((slice) => slice.slug === slug) ?? null;
    const { store: computed, ripple } = a.mergeDraft(facts, planned, { changed: moved, now: iso() });
    // A question this report withdrew before keeps the time it was withdrawn at.
    const path = a.questionsPath(state.run);
    const written = readText(path);
    const earlier = new Map<string, q.Question["withdrawn"]>();
    try {
      for (const question of (JSON.parse(written ?? "") as q.QuestionStore).questions) earlier.set(question.id, question.withdrawn);
    } catch {
      // no store yet, or one the merge replaces
    }
    const store: q.QuestionStore = {
      ...computed,
      questions: computed.questions.map((question) =>
        question.withdrawn && earlier.get(question.id) ? { ...question, withdrawn: earlier.get(question.id) } : question),
    };
    const invalid = q.storeErrors(store);
    if (invalid.length) throw new m.MarathonError(`${slug} is not merged, nothing was written – the store would be invalid:${listed(invalid)}`);

    // Everything that can refuse has refused before the first write.
    const document = documentFor(state.run, store, facts.after);
    const json = `${JSON.stringify(store, null, 2)}\n`;
    if (written !== json) writeText(path, json);
    if (document !== null) writeText(a.questionsPath(state.run, "md"), document);
    if (facts.changed.includes(GAP_REGISTER_FILE)) writeGapRegister({ onlyIfExists: true });

    const { warnings } = q.consistencyErrors(store, facts.after ?? {}, facts.glossary, facts.adrs);
    return { state: next, out: { store, ripple, warnings } };
  });

  const drafted = `\`${STATE_SCRIPT} slice ${slug} drafted\``;
  if (!merged) {
    say("MERGED", `${slug} – merged and committed already, nothing to do`);
    say("NEXT", drafted);
    return;
  }
  const { store, ripple, warnings } = merged;
  const record = store.slices[slug];
  const own = store.questions.filter((question) => question.slice === slug).map((question) => question.id);
  say("MERGED", `${slug} – ${own.length} question(s)${own.length ? `: ${own.join(", ")}` : ""}`);
  say("DRAFTED", `${record.drafted.ids.length} ID(s), ${record.drafted.terms.length} term(s)${record.builtOn.length ? ` · builds on ${record.builtOn.join(", ")}` : ""}`);
  for (const entry of ripple?.revise ?? []) say("REVISE", `${entry.slug} – ${[...entry.ids, ...entry.terms].join(", ")}`);
  if (ripple?.recheck.length) say("RECHECK", ripple.recheck.join(", "));
  for (const warning of warnings) say("WARNING", warning);
  say("WRITTEN", `${a.questionsPath(store.run)} and .md`);
  say("NEXT", `git add -A && git commit -m "adopt ${slug}: ${revise ? "revision" : "draft"}"`);
  if (!revise) say("THEN", drafted);
}

// --------------------------------------------------------------------------
// check, list, show – read-only
// --------------------------------------------------------------------------
function check(): void {
  const state = loaded();
  onRunBranch(state);
  const store = storeOf(state);
  const model = d.loadEventsModel();
  const errors: string[] = [];
  if (!model && existsSync(d.EVENTS_FILE)) errors.push(`${d.rel(d.EVENTS_FILE)} cannot be read`);
  const consistency = q.consistencyErrors(store, model ?? {}, a.glossaryOf(), a.adrsOf());
  errors.push(...consistency.errors);
  const warnings = [...consistency.warnings];

  const path = a.questionsPath(state.run, "md");
  const document = readText(path);
  if (document === null) errors.push(`${path} is missing – \`${SCRIPT} render\` writes it`);
  else {
    const parsed = q.parseAnswers(document);
    const answers = q.applyAnswers(store, parsed.answers, iso(), model);
    errors.push(...parsed.errors, ...answers.errors);
    warnings.push(...answers.warnings);
  }

  for (const error of errors) say("ERROR", error);
  for (const warning of warnings) say("WARNING", warning);
  if (errors.length) {
    process.exitCode = 1;
    return;
  }
  say("OK", `${store.questions.length} question(s) of ${Object.keys(store.slices).length} slice(s)`);
}

function list(): void {
  const state = loaded();
  const store = a.storeOfRun(state);
  const model = d.loadEventsModel();
  const slug = args.values.get("--slice");
  if (slug && !store?.slices[slug]) {
    const known = Object.keys(store?.slices ?? {});
    throw new m.MarathonError(`The store has no slice '${slug}'${known.length ? ` (it has: ${known.join(", ")})` : " – nothing is drafted yet"}.`);
  }
  const wanted = (store?.questions ?? [])
    .filter((question) => !slug || question.slice === slug)
    .filter((question) => !args.flags.has("--open") || !["applied", "withdrawn"].includes(q.questionState(question, model)));
  const entries = (store ? q.orderQuestions(store, wanted.map((question) => question.id)) : []).map((question) => ({
    id: question.id,
    slice: question.slice,
    kind: question.kind,
    state: q.questionState(question, model),
    impact: q.impactOf(store!, question.id).impact,
    question: question.question,
    // What the draft assumes until the user says otherwise.
    assumes: question.options.find((option) => option.key === question.recommended)!,
    answer: question.answer?.text ?? null,
    affects: question.affects,
    anchor: question.anchor,
    after: question.after,
  }));
  if (args.flags.has("--json")) {
    console.log(JSON.stringify(entries, null, 2));
    return;
  }
  for (const entry of entries) {
    const { ids, terms } = entry.affects;
    const affects = [ids.join(", "), terms.length ? `terms: ${terms.join(", ")}` : ""].filter(Boolean).join(" · ");
    console.log(`${entry.id} · ${entry.state} · ${entry.kind} · slice ${entry.slice} · impact ${entry.impact}`);
    console.log(`  ${entry.question}`);
    console.log(entry.answer ? `  answer: ${entry.answer}` : `  the draft assumes ${entry.assumes.key} – ${entry.assumes.answer}`);
    const anchor = Object.entries(entry.anchor).map(([kind, name]) => `${kind} ${name}`);
    const links = [affects ? `affects ${affects}` : "", ...anchor].filter(Boolean);
    if (links.length) console.log(`  ${links.join(" · ")}`);
  }
  console.log(entries.length ? `${entries.length} question(s)` : "No question.");
}

function show(id: string): void {
  const store = storeOf(loaded());
  const model = d.loadEventsModel();
  const question = store.questions.find((entry) => entry.id === id);
  if (!question) throw new m.MarathonError(`The store has no question ${id}.`);
  say("STATE", q.questionState(question, model));
  if (question.withdrawn) say("WITHDRAWN", question.withdrawn.reason);
  console.log(q.renderQuestion(store, id, model));
}

try {
  if (command === "merge") merge(word("the slug of a slice", SLUG), args.flags.has("--revise"));
  else if (command === "render") {
    word(null);
    loaded();
    const written = update((state) => {
      onRunBranch(state);
      const document = documentFor(state.run, storeOf(state), d.loadEventsModel());
      if (document !== null) writeText(a.questionsPath(state.run, "md"), document);
      return { state, out: { path: a.questionsPath(state.run, "md"), changed: document !== null } };
    });
    say(written.changed ? "WRITTEN" : "UNCHANGED", written.path);
  } else if (command === "check") {
    word(null);
    check();
  } else if (command === "list") {
    word(null);
    list();
  } else show(word("the ID of a question (Q-NNN)", /^Q-\d{3,}$/));
  // No process.exit here: a long list on a pipe has to be written out.
} catch (error) {
  if (error instanceof m.MarathonStop) {
    say("STOP", `${error.message} – end the run`);
    process.exit(3);
  }
  if (error instanceof m.MarathonError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
