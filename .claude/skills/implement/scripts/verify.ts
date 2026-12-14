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
 *
 * --reuse: when the last run was green on committed code and nothing but collected metrics and review files
 * changed since (`isReusablePath`), its result is recorded for HEAD without running anything – a merge commit whose
 * code equals the verified story branch (a serial marathon) needs no second run. Otherwise it runs as usual.
 *
 * Usage: node verify.ts [--e2e] [--reuse]
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as d from "../../../lib/discovery.ts";
import * as e from "../../../lib/engineering.ts";
import * as flaky from "../../../lib/flaky.ts";
import { changedPaths, gitRaw, isMetricsPath } from "../../../lib/git.ts";

const here = import.meta.dirname;
const steps: e.VerifyState["steps"] = [];

if (process.argv.includes("--reuse")) {
  const last = e.readVerifyState();
  const diff = last?.commit ? gitRaw(d.ROOT, ["diff", "--name-only", last.commit, "HEAD"]) : null;
  const changed = diff === null ? null : diff.split("\n").filter(Boolean);
  const refusal = e.reuseRefusal(last, changed, changedPaths(d.ROOT), process.argv.includes("--e2e"));
  if (refusal === null && last?.commit) {
    const from = last.reusedFrom ?? { branch: last.branch, commit: last.commit, at: last.at };
    e.writeVerifyState({
      at: new Date().toISOString(),
      branch: e.git("rev-parse", "--abbrev-ref", "HEAD"),
      commit: e.git("rev-parse", "--short", "HEAD"),
      dirty: false,
      ok: true,
      steps: last.steps,
      reusedFrom: from,
      ...(last.flaky?.length ? { flaky: last.flaky } : {}),
    });
    console.log(`✓ verify reused: the code is the code of the green run on ${from.branch ?? "?"}@${from.commit} (${from.at}) – nothing ran`);
    process.exit(0);
  }
  console.log(`━━ reuse ━━\nnot reused (${refusal}) – running every step`);
}

function run(name: string, command: string, args: string[] = [], advisory = false): void {
  console.log(`\n━━ ${name} ━━`);
  const r = spawnSync(command, args, { cwd: d.ROOT, stdio: "inherit" });
  const ok = r.status === 0;
  steps.push({ name, ok: ok || advisory });
  if (!ok) console.log(advisory ? `⚠ ${name} (advisory, not blocking)` : `✗ ${name} failed`);
}

function shell(name: string, command: string): void {
  console.log(`\n━━ ${name} ━━\n$ ${command}`);
  const r = spawnSync(command, { cwd: d.ROOT, stdio: "inherit", shell: true });
  const ok = r.status === 0;
  steps.push({ name, ok });
  if (!ok) console.log(`✗ ${name} failed`);
}

/** Runs a shell command, shows its output as it comes and keeps it – the test step's failed files are read from it. */
function captured(command: string): Promise<{ status: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(command, {
      cwd: d.ROOT,
      shell: true,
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
    steps.push({ name, ok: true });
    return;
  }
  const failed = flaky.failedTestFiles(first.output, d.ROOT);
  const retry = failed.length ? flaky.retryCommand(command, testFile, failed[0]) : null;
  const refusal = flaky.retryRefusal(failed, retry);
  if (refusal) {
    console.log(`✗ ${name} failed – not retried: ${refusal}`);
    steps.push({ name, ok: false });
    return;
  }
  console.log(`\n━━ ${name}: ${failed.length} failed file(s) once more, each on its own ━━`);
  const again: string[] = [];
  for (const file of failed) {
    const one = flaky.retryCommand(command, testFile, file)!;
    console.log(`$ ${one.command}`);
    const r = await captured(one.command);
    if (!flaky.retryGreen(r.status, r.output, file, one)) again.push(file);
  }
  if (again.length) {
    console.log(`✗ ${name} failed – red again on its own: ${again.join(", ")}`);
    steps.push({ name, ok: false });
    return;
  }
  for (const file of failed) console.log(`⚠ flaky: ${file} – failed in the suite, green on its own`);
  flakyFiles.push(...failed);
  steps.push({ name, ok: true });
}

/** Commands from the project profile; empty values are skipped. */
function profileCommands(): Record<string, string> {
  const file = join(d.ROOT, ".claude", "project.json");
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")).commands ?? {};
  } catch {
    return {};
  }
}

const commands = profileCommands();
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
  else shell(s, commands[s]);
}
for (const s of fallback) {
  if (s === "test") await testStep("npm run test", "npm run test", commands.testFile);
  else run(`npm run ${s}`, "npm", ["run", s]);
}
for (const s of appSteps.filter((s) => !commands[s] && !scripts[s])) {
  if (Object.keys(commands).length || Object.keys(scripts).length) {
    console.log(`\n━━ ${s} ━━\nno '${s}' command configured – skipped`);
    steps.push({ name: s, ok: true, skipped: true });
  }
}

const node = process.execPath;
const disc = join(here, "..", "..");
run("events.yaml", node, [join(disc, "event-storming", "scripts", "validate-events.ts")]);
run("stories + spec linter", node, [join(disc, "user-stories", "scripts", "validate-stories.ts")]);
// Research is evidence: expired or missing referenced files warn, they never fail the gate.
run("research sources", node, [join(disc, "research", "scripts", "research-check.ts"), "--referenced"], true);
// The map is generated; staleness is a warning (adoption may not have run yet), not a failed gate.
run("repository map", node, [join(disc, "adopt", "scripts", "repo-map.ts"), "--check"], true);
run("path-scoped rules", node, [join(disc, "adopt", "scripts", "rule-doc.ts"), "--check"], true);
run("gap register", node, [join(disc, "adopt", "scripts", "gap-register.ts"), "--check"], true);
run("project checks", node, [join(d.ROOT, ".claude", "hooks", "project-check.ts"), "--phase", "stop"]);
run("scenario ↔ test traceability", node, [join(here, "check-scenarios.ts")]);
run("domain ID traceability", node, [join(here, "check-commands.ts")]);
run("glossary language", node, [join(here, "check-language.ts")], true);

const ok = steps.every((s) => s.ok);
const at = new Date().toISOString();
const branch = e.git("rev-parse", "--abbrev-ref", "HEAD");
const commit = e.git("rev-parse", "--short", "HEAD");
// Collected metrics are bookkeeping: they do not make the verified code "dirty" – the flaky log is one of them.
const dirty = changedPaths(d.ROOT).some((f) => !isMetricsPath(f));
flaky.appendFlaky(d.ROOT, flakyFiles.map((file) => ({ at, file, branch, commit })));
e.writeVerifyState({ at, branch, commit, dirty, ok, steps, ...(flakyFiles.length ? { flaky: flakyFiles } : {}) });
const noted = flakyFiles.length ? ` – flaky: ${flakyFiles.join(", ")} (green on their own; do not run verify again for them)` : "";
console.log(`\n${ok ? `✓ verify passed${noted}` : "✗ verify FAILED: " + steps.filter((s) => !s.ok).map((s) => s.name).join(", ")}`);
process.exit(ok ? 0 : 1);
