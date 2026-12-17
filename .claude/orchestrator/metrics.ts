/**
 * The metrics of a story (plan T14): what the run knows about its steps becomes the story's metrics file – without
 * markers, without a transcript. Every number comes from `story.steps`, which the run's state holds anyway, so a step
 * that crashed or was cut off is there too.
 *
 *   storyMetrics       the `Entry` rows of the model steps, the `RunStep` rows of every step and the reviews
 *   writeStoryMetrics  appends them to `docs/stories/ST-NNN.json` of one checkout; every part skips what is there already
 *
 * `merge.ts` calls the second with the books of a merged story (one commit `ST-NNN: done` on the integration branch),
 * so a story that was never merged leaves no metrics file, and no commit lands on a story branch. `lib/` knows nothing
 * of this directory: the shapes live in `lib/metrics.ts`.
 */
import { appendEntries, appendReview, appendSteps, type Entry, type ReviewRecord, type ReviewVerdict, type RunStep, stepKind, zeroTokens } from "../lib/metrics.ts";
import { verdictWords } from "./reviews.ts";
import { splitModel } from "./step.ts";
import type { ReviewRecord as RunReview, StepRecord, StoryRun } from "./types.ts";

/** The steps a model took: everything but the gates and the merge. */
const isModelStep = (step: StepRecord["step"]): boolean => step === "implement" || step === "code-reviewer" || step === "acceptance-tester";

/** The phase name of a model step in the metrics: building, fixing or `review-<agent>` (`lib/metrics.ts`). */
export function phaseOf(step: Pick<StepRecord, "step" | "round">): string {
  const kind = stepKind(step);
  return kind === "build" ? "implementierung" : kind === "fix" ? "fixes" : `review-${kind}`;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The `Entry` of one model step. The key is the run and the step's number, so a second write of the same step is skipped. */
export function entryOf(story: Pick<StoryRun, "id">, run: string, step: StepRecord, recorded: string): Entry {
  const split = step.model === null ? null : splitModel(step.model, step.harness ?? "claude");
  const started = Date.parse(step.startedAt);
  const waited = Math.min(step.ms, step.waitedMs ?? 0);
  const u = step.usage;
  const agent = step.step === "implement" ? "story-builder" : step.step;
  return {
    key: `${run}|${step.n}`,
    target: story.id,
    phase: phaseOf(step),
    harness: step.harness === "claude" ? "claude-code" : step.harness ?? "unknown",
    run,
    session: step.session ?? "",
    agent,
    agentType: agent,
    model: split?.model ?? null,
    provider: split?.provider ?? null,
    start: step.startedAt,
    end: Number.isNaN(started) ? step.startedAt : iso(started + step.ms),
    messages: u ? 1 : 0,
    tokens: u ? { ...zeroTokens(), input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite } : zeroTokens(),
    harnessCostUsd: u?.costUsd ?? null,
    agentMs: step.ms - waited,
    // Nobody waited for the user: a question stops the story and `kataster staffellauf answers` starts a new step.
    userWaitMs: 0,
    recorded,
  };
}

export const stepOf = (run: string, step: StepRecord): RunStep => ({
  run,
  step: step.step,
  n: step.n,
  round: step.round,
  harness: step.harness,
  session: step.session,
  model: step.model,
  startedAt: step.startedAt,
  ms: step.ms,
  ...(step.waitedMs ? { waitedMs: step.waitedMs } : {}),
  usage: step.usage,
  result: step.result,
});

export interface StoryMetrics {
  entries: Entry[];
  steps: RunStep[];
}

/** A review of the run as the metrics file holds it: the verdict in the reviewer's words (`verdictWords`), the findings per severity. */
export function reviewOf(record: RunReview): Omit<ReviewRecord, "key"> {
  const count = (severity: string): number => record.findings.filter((f) => f.severity === severity).length;
  return {
    agent: record.agent,
    verdict: verdictWords(record).replaceAll(" ", "-") as ReviewVerdict,
    blocker: count("blocker"),
    major: count("major"),
    minor: count("minor"),
    question: record.questions.length,
    at: record.at,
  };
}

/** What the story's steps are in the metrics; `more` are steps that are not in the story's state yet (the merge). */
export function storyMetrics(story: Pick<StoryRun, "id" | "steps">, run: string, recorded: string, more: StepRecord[] = []): StoryMetrics {
  const all = [...story.steps, ...more];
  return {
    entries: all.filter((s) => isModelStep(s.step)).map((s) => entryOf(story, run, s, recorded)),
    steps: all.map((s) => stepOf(run, s)),
  };
}

/** Appends the entries, the steps and the reviews of a story to its metrics file below `root`; what is there is not written again. */
export function writeStoryMetrics(root: string, story: StoryRun, run: string, recorded: string, more: StepRecord[] = []): void {
  const { entries, steps } = storyMetrics(story, run, recorded, more);
  appendEntries(root, story.id, entries);
  appendSteps(root, story.id, steps);
  for (const record of story.reviews) appendReview(root, story.id, reviewOf(record));
}
