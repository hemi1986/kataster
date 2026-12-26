/**
 * What the tests of parallel stories (`orchestrator-parallel*.test.mjs`) share: stories with `touches`, a builder that
 * does the story it is called for, and a harness whose calls stay open until the test lets them end – so the test decides
 * which story is under way when, and nothing depends on how long a real step takes.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commit, failure, implemented, ok } from "./fake-harness.mjs";
import { project, storyFile } from "./project.mjs";

/** A story that names the paths it changes (`touches`); `slug` is also the directory its builder writes into. */
export function touching(id, slug, { touches = [`src/${slug}/**`], dependsOn = [], type = "chore" } = {}) {
  const text = storyFile(id, slug, { dependsOn }).replace("type: chore", `type: ${type}`).replace(/^title: .*$/m, `title: Build the ${slug} module`);
  const list = touches.length ? `touches:\n${touches.map((t) => `  - ${t}`).join("\n")}` : "touches: []";
  return text.replace(/^risk: low$/m, `risk: low\n${list}`);
}

/** The project of `stories` (`[id, slug, options]`). `track` makes the project's test command write to a log file. */
export function parallelProject(stories, { track = false, limits = {}, files = {}, setup = [] } = {}) {
  const log = track ? join(mkdtempSync(join(tmpdir(), "kataster-track-")), "tests.log") : null;
  const p = project({
    stories: [],
    limits,
    setup,
    ...(track ? { commands: { test: "node scripts/track.mjs" } } : {}),
    files: {
      ...Object.fromEntries(stories.map(([id, slug, options]) => [`docs/stories/${id}-${slug}.md`, touching(id, slug, options)])),
      ...(track ? { "scripts/track.mjs": TRACK(log) } : {}),
      ...files,
    },
  });
  return { ...p, slugs: Object.fromEntries(stories.map(([id, slug]) => [id, slug])), testLog: () => (log ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []) };
}

/** A test command that writes when it starts and ends, in which worktree, and which of the stories' directories it sees. */
const TRACK = (log) => `import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
const seen = existsSync("src") ? readdirSync("src").filter((d) => existsSync("src/" + d + "/index.ts")).sort().join(",") : "";
appendFileSync(${JSON.stringify(log)}, "start " + basename(process.cwd()) + " " + seen + "\\n");
await new Promise((resolve) => setTimeout(resolve, 80));
appendFileSync(${JSON.stringify(log)}, "end " + basename(process.cwd()) + "\\n");
`;

/** The builder: `src/<slug>/index.ts`, then the boxes of the story ticked – for whichever story the call is for. */
export const buildsStory = (slugs, { extra = {} } = {}) => (request) => {
  const id = request.story;
  const slug = slugs[id];
  commit(request.cwd, `src/${slug}/index.ts`, `export const ${slug.replace(/\W/g, "_")} = 1;\n`, `${id}: build`);
  for (const [path, content] of Object.entries(extra[id] ?? {})) commit(request.cwd, path, content, `${id}: ${path}`);
  const file = join(request.cwd, "docs", "stories", `${id}-${slug}.md`);
  commit(request.cwd, `docs/stories/${id}-${slug}.md`, readFileSync(file, "utf8").replaceAll("- [ ]", "- [x]"), `${id}: tick the criteria`);
  return ok(implemented({
    criteria: [
      { criterion: "The helper is extracted", kind: "file", ref: `src/${slug}/index.ts` },
      { criterion: "The notes are updated", kind: "note", ref: "the story has no notes to update" },
    ],
  }), { session: `ses_${id}` });
};

const WAIT_MS = 240_000;

/**
 * An adapter whose calls for the stories in `hold` end when the test calls `release(story)`; the others end at once.
 * `build(request, call)` is the answer. `flight` holds the stories with a call under way, `events` says what came when,
 * `calls` every request with the slot it ran in and – for a call at its start – the directories of `src` the worktree has.
 */
export function gatedHarness(build, { hold = [] } = {}) {
  const holds = new Set(hold);
  const gates = new Map();
  const gate = (id) => {
    if (!gates.has(id)) {
      let release;
      const promise = new Promise((resolve) => (release = resolve));
      gates.set(id, { promise, release });
    }
    return gates.get(id);
  };
  const watchers = [];
  const changed = () => watchers.slice().forEach((w) => w());
  const adapter = {
    name: "opencode",
    calls: [],
    events: [],
    flight: new Set(),
    peak: 0,
    closed: 0,
    async preflight() { return []; },
    async open() {},
    async close() { adapter.closed += 1; },
    async run(request) {
      const id = request.story;
      const seen = readSrc(request.cwd);
      adapter.calls.push({ story: id, step: request.step, slot: request.env.KATASTER_SLOT, session: request.session, seen, prompt: request.prompt });
      adapter.flight.add(id);
      adapter.peak = Math.max(adapter.peak, adapter.flight.size);
      adapter.events.push(`start ${id}`);
      changed();
      if (holds.has(id)) await gate(id).promise;
      adapter.flight.delete(id);
      adapter.events.push(`end ${id}`);
      changed();
      if (request.signal.aborted) return failure("aborted", "aborted");
      return build(request, adapter.calls.length);
    },
    /** Lets the calls of the story end, this one and the later ones. */
    release(id) {
      holds.delete(id);
      gate(id).release();
    },
    /** Resolves when `condition` holds; it is looked at after every start and end of a call and whenever `poke` is called. */
    until(condition, what = "the condition") {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (!condition()) return;
          watchers.splice(watchers.indexOf(check), 1);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          watchers.splice(watchers.indexOf(check), 1);
          reject(new Error(`gave up waiting for ${what}`));
        }, WAIT_MS);
        watchers.push(check);
        check();
      });
    },
    poke: changed,
  };
  return adapter;
}

function readSrc(cwd) {
  try {
    return readdirSync(join(cwd, "src")).filter((d) => existsSync(join(cwd, "src", d, "index.ts"))).sort();
  } catch {
    return [];
  }
}

/** Polls the run's state until `condition(state)` holds – the runs end by themselves, this only watches. */
export async function stateUntil(store, condition, what = "the state") {
  const end = Date.now() + WAIT_MS;
  while (Date.now() < end) {
    if (condition(store.read())) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`gave up waiting for ${what}`);
}

