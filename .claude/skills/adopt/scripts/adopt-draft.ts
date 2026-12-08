/**
 * The two mechanical ends of the drafter's pass in an adopt marathon – the counterpart of implement/scripts/worker.ts.
 * The drafter writes the documents of one slice and its report; this script says what it is given and checks what it
 * hands back. It writes neither the run state nor the question store, and commits nothing.
 *
 *   start <slug> [--revise]
 *       Checks that this slice is the drafter's to do – the claimed one with its evidence recorded, or with --revise a
 *       slice marked for revision – and names its files. Takes the run's worker lease (lib/lease.ts): the calling
 *       session is the drafter from now on, an earlier one is superseded and blocked by hooks/marathon-guard.ts.
 *   report <slug> --file <report.json>
 *       Refuses a session that is not that drafter, runs the draft gate on the checkout, files the report at its work
 *       path, keeps it for a resumed run (.claude/state/adopt-marathon-reports/) and prints the summary – the drafter's
 *       last message. A red gate writes nothing: repair the draft, or report `blocked` with the reason.
 *
 * Exit codes: 0 done · 1 refused (the message says what to fix) · 2 usage.
 *
 * `--caller <id>` is appended by the hooks, never typed; without it (a person in a terminal) nothing is checked.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "../../../lib/args.ts";
import * as a from "../../../lib/adopt-marathon.ts";
import * as d from "../../../lib/discovery.ts";
import { ADOPT_LEASE_FILE, isSuperseded, readLease, takeWorker, workerError, type WorkerHolder } from "../../../lib/lease.ts";
import * as m from "../../../lib/marathon.ts";

const SCRIPT = "node .claude/skills/adopt/scripts/adopt-draft.ts";
const STATE_SCRIPT = "node .claude/skills/adopt/scripts/adopt-state.ts";
const USAGE = `Usage:
  ${SCRIPT} start <slug> [--revise]
  ${SCRIPT} report <slug> --file <report.json>

  --revise         the slice is marked for revision (while the answers are applied)
  --file <file>    the drafter's report as JSON, e.g. .kataster/adopt/<run>/<slug>/report.json

Exit codes: 0 done · 1 refused · 2 usage.`;

/** The options each command takes, besides `--caller`. */
const COMMANDS: Record<string, string[]> = { start: ["--revise"], report: ["--file"] };
const VALUE_OPTIONS = ["--file", "--caller"];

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

// The slug is taken out before the strict parser sees the rest.
const words: string[] = [];
const argv: string[] = [];
for (let i = 0; i < rest.length; i += 1) {
  const arg = rest[i];
  if (VALUE_OPTIONS.includes(arg)) argv.push(arg, rest[++i] ?? "");
  else if (arg.startsWith("-")) argv.push(arg);
  else words.push(arg);
}
const args = parseArgs({ usage: USAGE, flags: ["--revise"], values: VALUE_OPTIONS }, argv);
for (const option of [...args.flags, ...args.values.keys()]) {
  if (option !== "--caller" && !COMMANDS[command].includes(option)) usage(`${command} takes no ${option}.`);
}
if (words.length > 1) usage(`Unknown argument: ${words[1]}`);
const slug = words[0] ?? usage(`${command} needs the slug of a slice.`);
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) usage(`'${slug}' is not the slug of a slice.`);

// KATASTER_MARATHON_NOW pins the clock – for tests only.
const iso = (): string => (process.env.KATASTER_MARATHON_NOW ? new Date(process.env.KATASTER_MARATHON_NOW) : new Date()).toISOString();
const caller = args.values.get("--caller") || null;

const say = (label: string, text: string): void => console.log(`${label.padEnd(12)} ${text}`);
const listed = (lines: string[]): string => `\n  - ${lines.join("\n  - ")}`;

function runningState(): a.AdoptRunState {
  const state = a.readAdoptState();
  if (!state) throw new m.MarathonError(`No adopt run – \`${STATE_SCRIPT} start-run\` starts one.`);
  if (state.status !== "running") throw new m.MarathonError(`Run ${state.run} is ${state.status} – nothing is drafted in it now.`);
  return state;
}

interface Pass {
  mode: a.DraftFacts["mode"];
  startCommit: string;
  pass: number;
}

/** The pass this slice is in: of the claim while the run drafts, of its revision while the answers are applied. */
function passOf(state: a.AdoptRunState): Pass {
  const current = m.currentBranch();
  if (current !== state.branch) throw new m.MarathonError(`The checkout is on '${current ?? "?"}', not on the run branch '${state.branch}'.`);
  if (state.phase === "answers") {
    // As `revise-next` recorded it, not as a file in the drafter's reach says.
    const startCommit = a.revisionStart(state.run, slug);
    const record = a.storeAt(startCommit, state.run)?.slices[slug];
    if (!record?.revise) throw new m.MarathonError(`${slug} is not marked for revision.`);
    return { mode: "revise", startCommit, pass: record.revisions + 1 };
  }
  const { claim } = state;
  if (claim?.slug !== slug) {
    throw new m.MarathonError(`${slug} is not claimed${claim ? ` (open claim: ${claim.slug})` : ""} – a drafter drafts the slice it is given.`);
  }
  if (claim.phase === "evidence") throw new m.MarathonError(`${slug}: its evidence is not recorded yet – the orchestrator runs \`${STATE_SCRIPT} evidence ${slug}\` first.`);
  if (claim.phase === "commit") throw new m.MarathonError(`${slug} is merged into the store already – nothing is left to draft.`);
  return { mode: "draft", startCommit: claim.startCommit, pass: claim.pass };
}

function start(): void {
  const state = runningState();
  const revise = args.flags.has("--revise");
  if (revise && state.phase !== "answers") throw new m.MarathonError("The run is drafting – a slice is revised while the answers are applied.");
  if (!revise && state.phase === "answers") throw new m.MarathonError(`The run applies the answers – a slice is only revised: \`${SCRIPT} start ${slug} --revise\`.`);
  const { mode, startCommit, pass } = passOf(state);

  let replaced: WorkerHolder | null = null;
  if (caller) {
    // The newest drafter wins; the one before it is blocked by hooks/marathon-guard.ts from now on.
    a.updateAdoptLease((held) => {
      const gone = held?.run === state.run ? isSuperseded(held, caller) : null;
      if (gone) throw new m.MarathonError(`This session was replaced as the ${gone.role === "worker" ? "drafter" : gone.role} of run ${state.run} at ${gone.at} – it drafts nothing any more.`);
      const taken = takeWorker(held, state.run, slug, pass, caller, iso());
      replaced = taken.replaced;
      return taken.lease;
    });
    const r = replaced as WorkerHolder | null;
    say("LEASE", `drafter of ${slug}, pass ${pass}${r ? ` – replaces ${r.caller} (${r.story}, pass ${r.pass}); its tool calls are blocked from now on` : ""}`);
  }

  const planned = state.plan?.slices.find((slice) => slice.slug === slug);
  const report = a.workPath(state.run, slug, "report.json");
  say("SLICE", `${slug} – ${mode}, pass ${pass}, from ${startCommit.slice(0, 7)}${planned?.cycleWith?.length ? ` · depends in a cycle on ${planned.cycleWith.join(", ")}` : ""}`);
  say("SCOPE", a.workPath(state.run, slug, "scope.json"));
  for (const file of a.lensFilesOf(state.run, slug)) say("EVIDENCE", a.workPath(state.run, slug, "evidence", file));
  if (mode === "revise") say("REVISE", a.workPath(state.run, slug, "revise.json"));
  const kind = planned?.kind ?? a.storeOfRun(state)?.slices[slug]?.kind;
  if (kind === "cluster") {
    const work = a.workPath(state.run, slug, "rule.md");
    say("RULE", `.claude/rules/${slug}.md – no edit tool may write below .claude/ in an unattended run: fill ${work}, then \`node .claude/skills/adopt/scripts/slice-doc.ts ${slug} --from ${work}\``);
  }
  if (a.storeOfRun(state)) say("QUESTIONS", "node .claude/skills/adopt/scripts/adopt-questions.ts list – what the slices so far stand on");
  const dirty = m.dirtyPaths();
  if (dirty.length) say("CONTINUE", `the tree holds ${dirty.length} uncommitted path(s), go on from them: ${dirty.slice(0, 10).join(", ")}${dirty.length > 10 ? ", …" : ""}`);
  say("REPORT", `write ${report}, then \`${SCRIPT} report ${slug} --file ${report}\``);
}

/** The report file as JSON; relative paths are those of the project. */
function reportIn(source: string): unknown {
  const file = isAbsolute(source) ? source : join(d.ROOT, source);
  if (!existsSync(file)) throw new m.MarathonError(`There is no report file: ${source}`);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new m.MarathonError(`${source} is not valid JSON: ${(error as Error).message}`);
  }
}

function report(source: string): void {
  const state = runningState();
  const notTheDrafter = workerError(readLease(ADOPT_LEASE_FILE), state.run, slug, caller);
  if (notTheDrafter) throw new m.MarathonError(`${slug}: no report – ${notTheDrafter}`);
  const { mode, startCommit, pass } = passOf(state);

  const raw = reportIn(source);
  const { facts } = a.draftFacts({ run: state.run, branch: state.branch, base: state.base, slug, mode, startCommit, report: raw });
  const errors = a.draftErrors(facts);
  if (errors.length) {
    throw new m.MarathonError(
      `${slug}: the draft does not pass the gate, nothing was kept:${listed(errors)}\n\n` +
        "Fix what is named and run the report again – or report `blocked` with the reason. `blocked` is a result, not a failure.",
    );
  }

  const filed = a.workPath(state.run, slug, "report.json");
  const kept = raw as a.DraftReport;
  // The merge reads the report from here.
  m.writeJson(join(d.ROOT, filed), kept);
  a.keepDraftReport({
    run: state.run, slug, pass, caller, at: iso(), startCommit,
    digest: a.treeDigest(startCommit), result: kept.result, report: kept as unknown as Record<string, unknown>,
  });
  console.log("```json");
  console.log(JSON.stringify(a.draftSummary(facts, filed), null, 2));
  console.log("```");
}

try {
  if (command === "start") start();
  else report(args.values.get("--file") ?? usage("report needs --file: the drafter's report as JSON."));
} catch (error) {
  if (error instanceof m.MarathonError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
