/**
 * Facts about a checkout, printed as JSON – run IN the worktree it describes (plan E9):
 *
 *   node .claude/orchestrator/probe.ts backlog          the `ready` stories in backlog order (`BacklogEntry[]`)
 *   node .claude/orchestrator/probe.ts story ST-NNN     the facts of one story (`StoryProbe`)
 *
 * `ROOT` in `lib/discovery.ts` hangs on the place of the file, so the orchestrator never imports a library to look
 * into a worktree: it starts this file from there. This is the one module of the orchestrator that reads the story
 * files and the code through `discovery.ts` and `engineering.ts`.
 *
 * Output is JSON and nothing else. A failure is `{ "error": "…" }` on stdout and exit 1, a wrong call exit 2.
 */
import * as d from "../lib/discovery.ts";
import * as e from "../lib/engineering.ts";
import { storyLane } from "../lib/lane.ts";
import { storyBranch } from "../lib/worker.ts";
import type { BacklogEntry, StoryProbe } from "./types.ts";

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function backlog(): BacklogEntry[] {
  const stories = e.storiesById();
  return e.readyInOrder(stories).map((s) => ({
    id: d.storyId(s),
    title: typeof s.meta.title === "string" ? s.meta.title : "",
    type: typeof s.meta.type === "string" ? s.meta.type : "domain",
    status: String(s.meta.status),
    lane: storyLane(s.meta).lane,
    aggregate: typeof s.meta.aggregate === "string" && s.meta.aggregate ? s.meta.aggregate : null,
    feature: d.featureOf(s.meta),
    touches: strings(s.meta.touches),
    openDeps: e.openDeps(s, stories),
    branch: storyBranch(s.path),
  }));
}

export function story(id: string): StoryProbe {
  const found = e.findStory(id);
  return {
    status: String(found.meta.status),
    lane: storyLane(found.meta).lane,
    checklist: e.checklist(found),
    coverage: e.scenarioCoverage(found),
    buildErrors: e.buildErrors(found),
    testFiles: e.projectFiles().filter(e.isTest),
  };
}

function main(argv: string[]): number {
  const [command, id, ...rest] = argv;
  const usage = (): number => {
    console.error("Usage: node probe.ts backlog | node probe.ts story ST-NNN");
    return 2;
  };
  if (command === "backlog" && id === undefined) return print(backlog);
  if (command === "story" && id && !rest.length) return print(() => story(id.toUpperCase()));
  return usage();
}

function print(produce: () => unknown): number {
  try {
    process.stdout.write(`${JSON.stringify(produce())}\n`);
    return 0;
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
