/**
 * `kataster staffellauf export <run> --out <dir>` (plan T14): the sessions of a run as `kataster.run` files, one file per session
 * and `index.json` with every model step of the run.
 *
 * A step is no session: a builder's session goes on over the rounds, so a run holds fewer sessions than model steps.
 * `export-run.ts` is called once for each session, as a process – format, redaction and the check for a known secret stay
 * where they are (`metrics/export/export-run.ts`); nothing here reads a transcript. A session that is not found is a
 * warning and stands in the index without a file; so does a step that never got a session. Any other failure of the
 * exporter (a secret pattern left after the redaction) is an error: no file, and the command ends with 1.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { HarnessName, RunState, StepRecord } from "./types.ts";

export const EXPORT_SCRIPT = join(".claude", "skills", "metrics", "export", "export-run.ts");

const MODEL_STEPS = new Set<string>(["implement", "code-reviewer", "acceptance-tester"]);

/** One model step of the index. `file` is relative to the output directory; null when the session was not exported. */
export interface IndexedStep {
  story: string;
  step: string;
  n: number;
  round: number;
  file: string | null;
  /** Why there is no file. */
  note?: string;
}

export interface RunIndex {
  version: 1;
  run: string;
  harness: HarnessName;
  steps: IndexedStep[];
}

/** The model steps of the run in story order, with the session they ran in. */
export function modelSteps(run: Pick<RunState, "stories">): { story: string; step: StepRecord }[] {
  return Object.values(run.stories).flatMap((s) => s.steps.filter((x) => MODEL_STEPS.has(x.step)).map((step) => ({ story: s.id, step })));
}

/** The name of a session's file: the story, the number of the first step in it and what it ran. */
export const sessionFile = (story: string, step: StepRecord): string => `${story.toLowerCase()}-${String(step.n).padStart(2, "0")}-${step.step}.json`;

export interface ExportResult {
  index: RunIndex;
  warnings: string[];
  errors: string[];
}

/** `exporter` runs the exporter for one session: its exit code and what it printed. The default is the script of the checkout. */
export type Exporter = (session: string, out: string) => { status: number | null; output: string };

export function scriptExporter(root: string, harness: HarnessName, env: NodeJS.ProcessEnv = process.env): Exporter {
  return (session, out) => {
    const r = spawnSync(process.execPath, [join(root, EXPORT_SCRIPT), "--session", session, "--out", out, "--harness", harness === "claude" ? "claude-code" : "opencode", "--repo", root], {
      cwd: root, encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024,
    });
    return { status: r.error ? 1 : r.status, output: r.error ? r.error.message : `${r.stdout}${r.stderr}` };
  };
}

/** Writes one file per session below `outDir` and `index.json`. */
export function exportRunSessions(run: RunState, outDir: string, exporter: Exporter): ExportResult {
  mkdirSync(outDir, { recursive: true });
  const steps: IndexedStep[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  // The result of a session, so that its later steps point to the same file.
  const sessions = new Map<string, { file: string | null; note?: string }>();
  for (const { story, step } of modelSteps(run)) {
    const entry = { story, step: step.step, n: step.n, round: step.round };
    if (!step.session) {
      const note = "the step has no session – it never got a reply";
      warnings.push(`${story} step ${step.n} (${step.step}): ${note}`);
      steps.push({ ...entry, file: null, note });
      continue;
    }
    const key = `${story}|${step.session}`;
    let result = sessions.get(key);
    if (!result) {
      const file = sessionFile(story, step);
      const done = exporter(step.session, resolve(outDir, file));
      if (done.status === 0) result = { file };
      else if (/^Session .* not found/m.test(done.output)) {
        result = { file: null, note: "the session was not found" };
        warnings.push(`${story} step ${step.n} (${step.step}): the session was not found`);
      } else {
        const why = done.output.split("\n").find((l) => l.trim()) ?? `exit ${done.status}`;
        result = { file: null, note: `the export failed: ${why.trim()}` };
        errors.push(`${story} step ${step.n} (${step.step}): ${why.trim()}`);
      }
      sessions.set(key, result);
    }
    steps.push({ ...entry, file: result.file, ...(result.note ? { note: result.note } : {}) });
  }
  const index: RunIndex = { version: 1, run: run.run, harness: run.harness, steps };
  writeFileSync(join(outDir, "index.json"), `${JSON.stringify(index, null, 2)}\n`, "utf8");
  return { index, warnings, errors };
}
