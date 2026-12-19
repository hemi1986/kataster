/**
 * The one quality gate – used by /implement, CI (`verify` in the project's task runner) and developers.
 *
 *   1. Project checks, from `commands` in `.claude/project.json` (falling back to the root package.json
 *      scripts): lint (incl. module boundary rules), typecheck, test (with --e2e also test:e2e)
 *   2. Discovery artifacts: events.yaml and stories are valid
 *   3. Traceability: scenario ↔ test titles, domain IDs in the code
 *   4. Glossary language (warnings only)
 *
 * Writes the result to .claude/state/last-verify.json (shown at session start). Exit 1 if any step failed.
 *
 * A failed test step is not run again as a whole: each failed test file runs once more on its own (`lib/flaky.ts`).
 * All green → the step is green and the files are reported as `flaky: <file>` (and logged to
 * docs/stories/metrics/flaky.jsonl); one red again, or no way to run one file → the step is red. The command for
 * one file is `commands.testFile` in `.claude/project.json` (`{file}`), else derived from the test command.
 * `verify.retryFlaky: false` there turns the retry off: a red test step stays red.
 *
 * --reuse: when the last run was green on committed code and nothing but collected metrics and review files
 * changed since (`isReusablePath`), its result is recorded for HEAD without running anything – a merge commit whose
 * code equals the verified story branch (a serial marathon) needs no second run. Otherwise it runs as usual.
 *
 * --json <file>: also writes the result of this run as `{ ok, at, commit, steps: [{ name, ok, skipped?, advisory?, output }] }`
 * – for a program that reads it (the orchestrator's gates). Every step then runs through `captured`, so its output is
 * shown as before and kept; `output` is the last 20 000 characters without colour codes and only on a red step. A
 * step that is only a hint carries `advisory: true`; it never turns `ok` red. A reused run is
 * `{ ok: true, reused: true, at, commit, steps: [] }`. Without the option nothing changes.
 *
 * Usage: node verify.ts [--e2e] [--reuse] [--json <file>]
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as d from "../../../lib/discovery.ts";
import * as e from "../../../lib/engineering.ts";
import * as flaky from "../../../lib/flaky.ts";
import { changedPaths, gitRaw, isMetricsPath } from "../../../lib/git.ts";

const here = import.meta.dirname;
const steps: e.VerifyState["steps"] = [];

/** One step as `--json` reports it. */
interface ReportStep {
  name: string;
  ok: boolean;
  skipped?: boolean;
  advisory?: boolean;
  output?: string;
}
const OUTPUT_MAX = 20_000;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
/** The end of a step's output, without colour codes, not starting in the middle of a surrogate pair. */
function outputTail(text: string): string {
  const plain = text.replace(ANSI, "");
  if (plain.length <= OUTPUT_MAX) return plain;
  const cut = plain.slice(-OUTPUT_MAX);
  return /^[\udc00-\udfff]/.test(cut) ? cut.slice(1) : cut;
}

/** `--json <file>`: where the result goes; null without the option. A missing value is a usage error. */
function jsonTarget(): string | null {
  const i = process.argv.indexOf("--json");
  if (i < 0) return null;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) {
    console.error("verify: --json needs a file, e.g. --json verify.json");
    process.exit(2);
  }
  return resolve(value);
}
const jsonFile = jsonTarget();
// A result of an earlier run must never be read for this one – verify may stop before it writes its own.
if (jsonFile) rmSync(jsonFile, { force: true });
const report: ReportStep[] = [];

function writeJson(doc: Record<string, unknown>): void {
  if (!jsonFile) return;
  mkdirSync(dirname(jsonFile), { recursive: true });
  const temp = `${jsonFile}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(doc, null, 2) + "\n", "utf8");
  renameSync(temp, jsonFile);
}

/** Notes a finished step: the state file's list (an advisory step counts as green there) and the `--json` report. */
function record(name: string, ok: boolean, how: { advisory?: boolean; skipped?: boolean; output?: string } = {}): void {
  steps.push({ name, ok: ok || how.advisory === true, ...(how.skipped ? { skipped: true } : {}) });
  if (!jsonFile) return;
  report.push({
    name,
    ok,
    ...(how.skipped ? { skipped: true } : {}),
    ...(how.advisory ? { advisory: true } : {}),
    ...(!ok && how.output !== undefined ? { output: outputTail(how.output) } : {}),
  });
}

if (process.argv.includes("--reuse")) {
  const last = e.readVerifyState();
  const diff = last?.commit ? gitRaw(d.ROOT, ["diff", "--name-only", last.commit, "HEAD"]) : null;
  const changed = diff === null ? null : diff.split("\n").filter(Boolean);
  const refusal = e.reuseRefusal(last, changed, changedPaths(d.ROOT), process.argv.includes("--e2e"));
  if (refusal === null && last?.commit) {
    const from = last.reusedFrom ?? { branch: last.branch, commit: last.commit, at: last.at };
    const at = new Date().toISOString();
    const commit = e.git("rev-parse", "--short", "HEAD");
    e.writeVerifyState({
      at,
      branch: e.git("rev-parse", "--abbrev-ref", "HEAD"),
      commit,
      dirty: false,
      ok: true,
      steps: last.steps,
      reusedFrom: from,
      ...(last.flaky?.length ? { flaky: last.flaky } : {}),
    });
    // The flaky files of the run it reuses stay named: a test that wobbled for the builder is not lost on the way.
    writeJson({ ok: true, reused: true, at, commit, steps: [], ...(last.flaky?.length ? { flaky: last.flaky } : {}) });
    console.log(`✓ verify reused: the code is the code of the green run on ${from.branch ?? "?"}@${from.commit} (${from.at}) – nothing ran`);
    process.exit(0);
  }
  console.log(`━━ reuse ━━\nnot reused (${refusal}) – running every step`);
}

async function run(name: string, command: string, args: string[] = [], advisory = false): Promise<void> {
  console.log(`\n━━ ${name} ━━`);
  let ok: boolean;
  let output: string | undefined;
  if (jsonFile) {
    const r = await captured(command, args);
    ok = r.status === 0;
    output = r.output;
  } else {
    ok = spawnSync(command, args, { cwd: d.ROOT, stdio: "inherit" }).status === 0;
  }
  record(name, ok, { advisory, output });
  if (!ok) console.log(advisory ? `⚠ ${name} (advisory, not blocking)` : `✗ ${name} failed`);
}

async function shell(name: string, command: string): Promise<void> {
  console.log(`\n━━ ${name} ━━\n$ ${command}`);
  let ok: boolean;
  let output: string | undefined;
  if (jsonFile) {
    const r = await captured(command);
    ok = r.status === 0;
    output = r.output;
  } else {
    ok = spawnSync(command, { cwd: d.ROOT, stdio: "inherit", shell: true }).status === 0;
  }
  record(name, ok, { output });
  if (!ok) console.log(`✗ ${name} failed`);
}

/**
 * Runs a command (in a shell when no arguments are given), shows its output as it comes and keeps it – the test
 * step's failed files and `--json` are read from it.
 */
function captured(command: string, args?: string[]): Promise<{ status: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(command, args ?? [], {
      cwd: d.ROOT,
      shell: args === undefined,
      stdio: ["inherit", "pipe", "pipe"],
      // The output is a pipe now: keep the colours a terminal would get.
      env: process.stdout.isTTY && !process.env.NO_COLOR ? { ...process.env, FORCE_COLOR: process.env.FORCE_COLOR ?? "1" } : process.env,
    });
    const chunks: string[] = [];
    let kept = 0;
    const keep = (to: NodeJS.WriteStream) => (chunk: Buffer) => {
      to.write(chunk);
      // The tail is enough: runners list what failed at the end. 8 MB bounds a very loud suite.
      chunks.push(chunk.toString("utf8"));
      kept += chunk.length;
      while (kept > 8_000_000 && chunks.length > 1) kept -= Buffer.byteLength(chunks.shift()!);
    };
    child.stdout.on("data", keep(process.stdout));
    child.stderr.on("data", keep(process.stderr));
    child.on("error", () => done({ status: null, output: chunks.join("") }));
    child.on("close", (status) => done({ status, output: chunks.join("") }));
  });
}

const flakyFiles: string[] = [];

/** The test step: a failure is retried per failed file, once (`lib/flaky.ts`). */
async function testStep(name: string, command: string, testFile: string | undefined): Promise<void> {
  console.log(`\n━━ ${name} ━━\n$ ${command}`);
  const first = await captured(command);
  if (first.status === 0) {
    record(name, true);
    return;
  }
  const failed = flaky.failedTestFiles(first.output, d.ROOT);
  const retry = failed.length ? flaky.retryCommand(command, testFile, failed[0]) : null;
  const refusal = flaky.retryRefusal(failed, retry, flaky.retryEnabled(profile));
  if (refusal) {
    console.log(`✗ ${name} failed – not retried: ${refusal}`);
    record(name, false, { output: first.output });
    return;
  }
  console.log(`\n━━ ${name}: ${failed.length} failed file(s) once more, each on its own ━━`);
  const again: string[] = [];
  // The report keeps the whole suite's output first and the files' own runs after it – the end is what is read.
  let output = first.output;
  for (const file of failed) {
    const one = flaky.retryCommand(command, testFile, file)!;
    console.log(`$ ${one.command}`);
    const r = await captured(one.command);
    output += `\n$ ${one.command}\n${r.output}`;
    if (!flaky.retryGreen(r.status, r.output, file, one)) again.push(file);
  }
  if (again.length) {
    console.log(`✗ ${name} failed – red again on its own: ${again.join(", ")}`);
    record(name, false, { output });
    return;
  }
  for (const file of failed) console.log(`⚠ flaky: ${file} – failed in the suite, green on its own`);
  flakyFiles.push(...failed);
  record(name, true);
}

/** The project profile; a missing or broken file is an empty one. */
function readProfile(): { commands?: Record<string, string> } {
  const file = join(d.ROOT, ".claude", "project.json");
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch {
    return {};
  }
}

const profile = readProfile();
/** Empty values are skipped. */
const commands: Record<string, string> = profile.commands ?? {};
const appSteps = ["lint", "typecheck", "test", ...(process.argv.includes("--e2e") ? ["e2e"] : [])];
const scripts = e.appScripts();
const configured = appSteps.filter((s) => commands[s]);
const fallback = appSteps.filter((s) => !commands[s] && scripts[s]);

if (!configured.length && !fallback.length) {
  console.log(
    "━━ project ━━\nNo lint/typecheck/test commands configured in `.claude/project.json` and no root package.json scripts – project checks skipped.",
  );
}
for (const s of configured) {
  if (s === "test") await testStep(s, commands[s], commands.testFile);
  else await shell(s, commands[s]);
}
for (const s of fallback) {
  if (s === "test") await testStep("npm run test", "npm run test", commands.testFile);
  else await run(`npm run ${s}`, "npm", ["run", s]);
}
for (const s of appSteps.filter((s) => !commands[s] && !scripts[s])) {
  if (Object.keys(commands).length || Object.keys(scripts).length) {
    console.log(`\n━━ ${s} ━━\nno '${s}' command configured – skipped`);
    record(s, true, { skipped: true });
  }
}

const node = process.execPath;
const disc = join(here, "..", "..");
await run("events.yaml", node, [join(disc, "event-storming", "scripts", "validate-events.ts")]);
await run("stories + spec linter", node, [join(disc, "user-stories", "scripts", "validate-stories.ts")]);
// Research is evidence: expired or missing referenced files warn, they never fail the gate.
await run("research sources", node, [join(disc, "research", "scripts", "research-check.ts"), "--referenced"], true);
// The map is generated; staleness is a warning (adoption may not have run yet), not a failed gate.
await run("repository map", node, [join(disc, "adopt", "scripts", "repo-map.ts"), "--check"], true);
await run("path-scoped rules", node, [join(disc, "adopt", "scripts", "rule-doc.ts"), "--check"], true);
await run("gap register", node, [join(disc, "adopt", "scripts", "gap-register.ts"), "--check"], true);
await run("project checks", node, [join(d.ROOT, ".claude", "hooks", "project-check.ts"), "--phase", "stop"]);
await run("scenario ↔ test traceability", node, [join(here, "check-scenarios.ts")]);
await run("domain ID traceability", node, [join(here, "check-commands.ts")]);
await run("glossary language", node, [join(here, "check-language.ts")], true);

const ok = steps.every((s) => s.ok);
const at = new Date().toISOString();
const branch = e.git("rev-parse", "--abbrev-ref", "HEAD");
const commit = e.git("rev-parse", "--short", "HEAD");
// Collected metrics are bookkeeping: they do not make the verified code "dirty" – the flaky log is one of them.
const dirty = changedPaths(d.ROOT).some((f) => !isMetricsPath(f));
// An orchestrated run writes the log itself, on the integration branch: a line appended here could be committed by a
// builder and would make the rebase of the next story conflict, even though the gates put the file back afterwards.
if (process.env.KATASTER_ORCHESTRATED !== "1") flaky.appendFlaky(d.ROOT, flakyFiles.map((file) => ({ at, file, branch, commit })));
e.writeVerifyState({ at, branch, commit, dirty, ok, steps, ...(flakyFiles.length ? { flaky: flakyFiles } : {}) });
writeJson({ ok, at, commit, steps: report, ...(flakyFiles.length ? { flaky: flakyFiles } : {}) });
const noted = flakyFiles.length ? ` – flaky: ${flakyFiles.join(", ")} (green on their own; do not run verify again for them)` : "";
console.log(`\n${ok ? `✓ verify passed${noted}` : "✗ verify FAILED: " + steps.filter((s) => !s.ok).map((s) => s.name).join(", ")}`);
process.exit(ok ? 0 : 1);
