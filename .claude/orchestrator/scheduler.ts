/**
 * The scheduler (plan T16): which story starts next when others are under way. Pure – no file, no process, no clock;
 * the driver reads the facts (the backlog, the stories that run) and passes them in.
 *
 * A story holds its conflict keys from the moment it starts until it is `done` or `blocked`. Two stories whose keys
 * overlap never run at the same time. `pickNext` is the one place that chooses: with nothing running it is the first
 * story in backlog order that may start (what `nextEntry` was), so a serial run (`--parallel 1`) and `--dry-run` choose
 * as before.
 */
import { isTestPath, matchesAny } from "../lib/glob.ts";
import type { BacklogEntry } from "./types.ts";

/** Every other story overlaps with it: it runs alone. */
export const ANY = "*";

/** The tech task that sets up the foundation touches what it wants – it runs alone. */
const ALONE_TYPE = "tech-task";

/** An aggregate ID (`AGG-…`); every other key is a path or a glob. */
const isAggregate = (key: string): boolean => key.startsWith("AGG-");

/** What a story holds while it runs: the facts `conflictKeys` needs. */
export interface Keyed {
  type: string;
  aggregate: string | null;
  touches: readonly string[];
}

/**
 * The aggregate, if there is one, and every path of `touches` that names no tests (`isTestPath` – every story changes
 * tests). A tech task and a story without `touches` (missing or empty; decided before the tests are left out) hold
 * `["*"]`: nothing is known about what they change, so they run alone. A story without an aggregate whose `touches`
 * name only tests holds nothing: `[]`, which overlaps with no story but one with `*`.
 */
export function conflictKeys(story: Keyed): string[] {
  if (story.type === ALONE_TYPE || !story.touches.length) return [ANY];
  return [...new Set([...(story.aggregate ? [story.aggregate] : []), ...story.touches.filter((t) => !isTestPath(t))])];
}

/** The part of a pattern in front of its first wildcard, cut back to a `/`; a path without a wildcard is its own. */
const fixedPart = (pattern: string): string => {
  const at = pattern.search(/[*?[{]/);
  return at === -1 ? pattern : pattern.slice(0, at).replace(/[^/]*$/, "");
};

/** `a` is `b` or lies below it. */
const below = (a: string, b: string): boolean => a === b || b === "" || a.startsWith(b.endsWith("/") ? b : `${b}/`);

function keysOverlap(a: string, b: string): boolean {
  if (isAggregate(a) || isAggregate(b)) return a === b;
  const [x, y] = [fixedPart(a), fixedPart(b)];
  return below(x, y) || below(y, x);
}

/**
 * Whether two sets of keys overlap. `*` meets everything, the same aggregate meets itself, and two paths or globs meet
 * when the fixed part in front of the first wildcard of one begins like the fixed part of the other, at a `/` (an empty
 * one meets everything). That is a superset of "a file satisfies both" – in doubt it is a conflict.
 */
export function overlaps(a: readonly string[], b: readonly string[]): boolean {
  // `*` also meets a story that holds nothing: it runs alone.
  if (a.includes(ANY) || b.includes(ANY)) return true;
  return a.some((x) => b.some((y) => keysOverlap(x, y)));
}

/** A story of the run that is `planned` again (after `answers` or `retry`) and waits to start. */
export interface WaitingStory {
  id: string;
  conflictKeys: readonly string[];
}

/** A story that holds its keys: it has started, or the driver is setting it up. */
export interface RunningStory {
  id: string;
  conflictKeys: readonly string[];
}

/** A story the run took up again (`resume`, `answers`, `retry`): under way, with its own slot, and no runner yet. */
export interface ResumedStory {
  id: string;
  /** The slot its worktree was set up with; the setup ran with it, so it never changes. Null: it had none. */
  slot: number | null;
  conflictKeys: readonly string[];
}

/**
 * The story under way that may get its runner now, or null. Stories that were blocked one after the other can be under way
 * together after `answers` or `retry` although they never ran together: the same rule holds as for a new one – it starts
 * only when its keys overlap with none that runs and its stored slot is free. The first such one in the
 * run's order starts; with none, the caller waits for a runner to end and asks again.
 */
export function pickResumed(resumed: readonly ResumedStory[], running: readonly RunningStory[], takenSlots: readonly number[]): ResumedStory | null {
  for (const story of resumed) {
    if (story.slot !== null && takenSlots.includes(story.slot)) continue;
    if (running.some((r) => overlaps(r.conflictKeys, story.conflictKeys))) continue;
    return story;
  }
  return null;
}

export interface PickInput {
  /** The `ready` stories of the integration branch in backlog order. */
  entries: readonly BacklogEntry[];
  /** The stories of the run that wait to start again, in the run's order: they go before every new story. */
  waiting: readonly WaitingStory[];
  running: readonly RunningStory[];
  /** Every story ID the run has (a new story is none of them). */
  taken: ReadonlySet<string>;
  /** `--stories`, or null. */
  only: readonly string[] | null;
  /** Stories at the same time at most (`run.parallel`). */
  parallel: number;
  /** How often a story with `*` has been passed by a later one; the caller keeps it between two calls. */
  passed?: ReadonlyMap<string, number>;
  /** Stories that do not start in this run (`heldStories`): another story proposes a change to their file. */
  held?: ReadonlySet<string>;
}

export type Picked =
  | { kind: "waiting"; id: string; passed: Map<string, number> }
  | { kind: "new"; entry: BacklogEntry; passed: Map<string, number> };

/**
 * The story that starts next, or null: the run is full, or nothing can start now.
 *
 * Candidates are the waiting stories of the run, then the entries that no run has taken, that have no open dependency,
 * no checklist item that only a person can do (`human`, I3) and – when `only` is set – are named in it. The first one
 * that overlaps with no running story starts. A story with `*` waits until nothing runs; one that waits for that may be
 * passed by later ones, but at most `parallel` times – after that nothing starts in front of it.
 *
 * A held story is no candidate; what depends on it keeps its open dependency and waits by itself.
 *
 * `passed` in the answer is the counter with this choice taken in; the caller keeps it for the next call.
 */
export function pickNext(input: PickInput): Picked | null {
  const { running, parallel } = input;
  if (running.length >= parallel) return null;
  const held = (id: string): boolean => input.held?.has(id) === true;
  const candidates: ({ kind: "waiting"; id: string; keys: readonly string[] } | { kind: "new"; id: string; keys: readonly string[]; entry: BacklogEntry })[] = [
    ...input.waiting.filter((w) => !held(w.id)).map((w) => ({ kind: "waiting" as const, id: w.id, keys: w.conflictKeys })),
    ...input.entries
      .filter((e) => !input.taken.has(e.id) && !held(e.id) && !e.openDeps.length && !e.human.length && (!input.only || input.only.includes(e.id)))
      .map((entry) => ({ kind: "new" as const, id: entry.id, keys: conflictKeys(entry), entry })),
  ];
  const skipped: string[] = [];
  for (const c of candidates) {
    if (!running.some((r) => overlaps(r.conflictKeys, c.keys))) {
      const passed = new Map(input.passed ?? []);
      for (const id of skipped) passed.set(id, (passed.get(id) ?? 0) + 1);
      return c.kind === "waiting" ? { kind: "waiting", id: c.id, passed } : { kind: "new", entry: c.entry, passed };
    }
    if (c.keys.includes(ANY)) {
      if ((input.passed?.get(c.id) ?? 0) >= parallel) return null;
      skipped.push(c.id);
    }
  }
  return null;
}

// --------------------------------------------------------------------------
// Held stories and the stories that wait
// --------------------------------------------------------------------------
const STORY_ID = /^docs\/stories\/([A-Za-z]+-\d+)(?:-[^/]*)?\.md$/;

/**
 * The stories whose file another story of the run proposes to change (its `proposals`): a story that is rewritten by a patch
 * the user has not applied yet starts in no run – it would be built to a text that is about to change. The map says which
 * story proposes the change (the first, in the run's order).
 */
export function heldStories(stories: Readonly<Record<string, { id: string; proposals?: readonly { paths: readonly string[] }[] }>>): Map<string, string> {
  const held = new Map<string, string>();
  for (const story of Object.values(stories)) {
    for (const path of (story.proposals ?? []).flatMap((p) => p.paths)) {
      const id = STORY_ID.exec(path)?.[1].toUpperCase();
      if (id && id !== story.id.toUpperCase() && !held.has(id)) held.set(id, story.id);
    }
  }
  return held;
}

/** A ready story the run did not start because of another story, and why. */
export interface Waiting { id: string; title: string; why: string }

interface WaitInput {
  /** The `ready` stories of the integration branch at the end of the run. */
  entries: readonly Pick<BacklogEntry, "id" | "title" | "openDeps" | "human">[];
  stories: Readonly<Record<string, { id: string; title: string; phase: string; blocked: { kind: string } | null }>>;
  held: ReadonlyMap<string, string>;
  /** `--stories`, or null. */
  only: readonly string[] | null;
}

/**
 * The ready stories of the selection that do not start because they wait – directly or through other stories – for a story
 * that is blocked or held. A story that merely was not reached (a limit, the budget) is not one of them. A story the run holds
 * in `planned` counts as well. Each answer names the story at the root of the chain: `waits for ST-220 (blocked: question)`,
 * `held: ST-220 proposes a change to it`.
 */
export function waitingStories(input: WaitInput): Waiting[] {
  const { stories, held } = input;
  const entries = new Map(input.entries.map((e) => [e.id, e]));
  const selected = (id: string): boolean => !input.only || input.only.includes(id);
  const heldWhy = (id: string): string => `${held.get(id)} proposes a change to it`;

  /** The root a story waits for, and the stories in between; null when it waits for none. */
  const root = (id: string, seen: Set<string>): { text: string; via: string[] } | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    const run = stories[id];
    if (run?.phase === "blocked") return { text: `${id} (blocked: ${run.blocked?.kind ?? "?"})`, via: [] };
    if (held.has(id)) return { text: `${id} (held: ${heldWhy(id)})`, via: [] };
    const entry = entries.get(id);
    for (const dep of entry?.openDeps ?? []) {
      const found = root(dep, seen);
      if (found) return { text: found.text, via: [id, ...found.via] };
    }
    return null;
  };

  const out: Waiting[] = [];
  const consider = (id: string, title: string, openDeps: readonly string[]): void => {
    if (held.has(id)) return void out.push({ id, title, why: `held: ${heldWhy(id)}` });
    const seen = new Set([id]);
    for (const dep of openDeps) {
      const found = root(dep, seen);
      if (found) return void out.push({ id, title, why: `waits for ${found.text}${found.via.length ? `, through ${found.via.join(", ")}` : ""}` });
    }
  };
  for (const run of Object.values(stories)) if (run.phase === "planned" && selected(run.id)) consider(run.id, run.title, entries.get(run.id)?.openDeps ?? []);
  for (const entry of input.entries) if (!stories[entry.id] && !entry.human.length && selected(entry.id)) consider(entry.id, entry.title, entry.openDeps);
  return out;
}

// --------------------------------------------------------------------------
// What a story changed that its `touches` did not name
// --------------------------------------------------------------------------
/** Files the scripts of the workflow write for every story: the backlog, the repo map, the reviews, the metrics. */
const GENERATED = [/^docs\/stories\/(BACKLOG|DONE)\.md$/, /^docs\/architecture\/repo-map\./, /^docs\/reviews\//, /^docs\/stories\/metrics\//];

/**
 * The changed files of a story that no entry of its `touches` covers – planning only, it stops nothing. Tests
 * (`isTestPath`), files that scripts write (`GENERATED`) and the story's own file do not count; a story without `touches` has no plan to deviate from. An entry
 * covers a file when the glob matches it or the file lies below the entry (a directory written without `/**`).
 */
export function touchDeviations(changed: readonly string[], touches: readonly string[], id: string): string[] {
  if (!touches.length) return [];
  const own = new RegExp(`^docs/stories/${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(-[^/]*)?\\.md$`, "i");
  return changed.filter((file) => !isTestPath(file) && !GENERATED.some((g) => g.test(file)) && !own.test(file) && !matchesAny(file, [...touches]) && !touches.some((t) => file.startsWith(t.endsWith("/") ? t : `${t}/`)));
}
