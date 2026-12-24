/**
 * Facts about a checkout, printed as JSON – run IN the worktree it describes (plan E9):
 *
 *   node .claude/orchestrator/probe.ts backlog          the `ready` stories in backlog order (`BacklogEntry[]`)
 *   node .claude/orchestrator/probe.ts story ST-NNN     the facts of one story (`StoryProbe`)
 *   node .claude/orchestrator/probe.ts rehearsal        what the rehearsal of a run needs (`RehearsalProbe`)
 *   node .claude/orchestrator/probe.ts commands         the commands a builder runs (`ProjectCommands`)
 *
 * `ROOT` in `lib/discovery.ts` hangs on the place of the file, so the orchestrator never imports a library to look
 * into a worktree: it starts this file from there. This is the one module of the orchestrator that reads the story
 * files and the code through `discovery.ts` and `engineering.ts`.
 *
 * Output is JSON and nothing else. A failure is `{ "error": "…" }` on stdout and exit 1, a wrong call exit 2.
 */
import { readFileSync } from "node:fs";
import { loadProfile } from "../lib/config.ts";
import * as d from "../lib/discovery.ts";
import * as e from "../lib/engineering.ts";
import { storyLane } from "../lib/lane.ts";
import { storyBranch } from "../lib/worker.ts";
import { firstSentence, isOpenHotspot } from "../lib/pack.ts";
import type { BacklogEntry, ProjectCommands, RehearsalProbe, StoryProbe } from "./types.ts";

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function backlog(): BacklogEntry[] {
  return entriesOf(e.storiesById());
}

function entriesOf(stories: Map<string, d.Story>): BacklogEntry[] {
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
    human: e.humanItems(s),
  }));
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a rule ID stands in a text as a whole word: `HS-1` is not in `HS-12`. */
const mentions = (text: string, id: string): boolean => new RegExp(`(?<![A-Za-z0-9_-])${escape(id)}(?![A-Za-z0-9_]|-[A-Za-z0-9])`).test(text);

/**
 * The open hotspots of a story: those whose ID or one of whose `refs` stands anywhere in the story file, frontmatter
 * included. The same reach as the context pack, where an open hotspot is a question the builder may not decide.
 */
function hotspotsOf(text: string, hotspots: d.Obj[]): { id: string; question: string }[] {
  return hotspots
    .filter((h) => typeof h.id === "string" && isOpenHotspot(h))
    .filter((h) => [h.id, ...(Array.isArray(h.refs) ? h.refs : [])].some((id) => typeof id === "string" && mentions(text, id)))
    .map((h) => ({ id: String(h.id), question: firstSentence(typeof h.question === "string" ? h.question : "") }));
}

export function rehearsal(): RehearsalProbe {
  const stories = e.storiesById();
  const entries = entriesOf(stories);
  const model = d.loadEventsModel();
  const all: d.Obj[] = model && Array.isArray(model.hotspots) ? model.hotspots : [];
  const hotspots: RehearsalProbe["hotspots"] = {};
  const details: RehearsalProbe["details"] = {};
  for (const entry of entries) {
    const found = stories.get(entry.id);
    hotspots[entry.id] = found && all.length ? hotspotsOf(readFileSync(found.path, "utf8"), all) : [];
    if (found) details[entry.id] = { file: d.rel(found.path), criteria: [...e.scenarioTitles(found), ...e.checklist(found).map((c) => c.text)] };
  }
  const features: RehearsalProbe["features"] = Object.fromEntries([...stories].flatMap(([id, s]) => {
    const feature = d.featureOf(s.meta);
    return feature === null ? [] : [[id, feature]];
  }));
  return { entries, status: Object.fromEntries([...stories].map(([id, s]) => [id, String(s.meta.status)])), features, hotspots, details };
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

export function commands(): ProjectCommands {
  const set = loadProfile().commands ?? {};
  const out: ProjectCommands = {};
  for (const key of ["test", "testFile", "typecheck", "lint"] as const) {
    if (typeof set[key] === "string" && set[key].trim()) out[key] = set[key].trim();
  }
  return out;
}

function main(argv: string[]): number {
  const [command, id, ...rest] = argv;
  const usage = (): number => {
    console.error("Usage: node probe.ts backlog | node probe.ts rehearsal | node probe.ts commands | node probe.ts story ST-NNN");
    return 2;
  };
  if (command === "backlog" && id === undefined) return print(backlog);
  if (command === "rehearsal" && id === undefined) return print(rehearsal);
  if (command === "commands" && id === undefined) return print(commands);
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
