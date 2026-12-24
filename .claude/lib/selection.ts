/**
 * The selection of an unattended run: `--stories ST-001,ST-002` or `--feature <slug>`, for `/marathon` and
 * `kataster staffellauf` alike. This is the one place that turns the option into story IDs and says whether a run may
 * start with them.
 *
 * The answer is a fixed list: a story that joins the feature later is not in the run, and a resumed run keeps the list.
 * A ready story of the selection whose open dependency this run cannot build – outside the selection, or not `ready` –
 * refuses the start: it would wait until the run ends, and nobody would notice before that.
 *
 * Pure: the facts are passed in, nothing is read.
 */
export interface SelectionAsk {
  /** `--stories`, or null. */
  stories: readonly string[] | null;
  /** `--feature`, or null; only one of the two is set. */
  feature: string | null;
}

export interface SelectionStory {
  id: string;
  status: string;
  feature: string | null;
  /** The dependencies that are not `done`; read for `ready` stories only. */
  openDeps: readonly string[];
}

export interface Selection {
  /** The stories the run may build: those named, or the `ready` ones of the feature. */
  ids: string[];
  /** How many of them are `ready`. */
  ready: number;
  /** Why the run must not start. */
  errors: string[];
  /** What the user should know: selected stories the run leaves out. */
  warnings: string[];
}

/** `--stories` as a list of IDs, or null when it is not one. */
export function parseStoryIds(raw: string): string[] | null {
  const ids = [...new Set(raw.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean))];
  return ids.length && ids.every((id) => /^ST-\d+$/.test(id)) ? ids : null;
}

const CLOSED = new Set(["done", "superseded"]);

/** `stories` is the whole backlog, the `ready` ones in backlog order. */
export function selectStories(stories: readonly SelectionStory[], ask: SelectionAsk): Selection {
  const byId = new Map(stories.map((s) => [s.id, s]));
  const errors: string[] = [];
  const warnings: string[] = [];
  const notReady = (id: string): string => {
    const status = byId.get(id)?.status;
    return status === undefined ? "does not exist" : `is ${status}, not ready`;
  };

  let named: string[];
  if (ask.feature !== null) {
    const members = stories.filter((s) => s.feature === ask.feature);
    if (!members.length) return { ids: [], ready: 0, errors: [`no story belongs to the feature '${ask.feature}'`], warnings };
    // What is closed already is no news: a feature is often built in several runs.
    named = members.filter((s) => !CLOSED.has(s.status)).map((s) => s.id);
  } else named = [...(ask.stories ?? [])];

  const ready = named.filter((id) => byId.get(id)?.status === "ready");
  for (const id of named) if (!ready.includes(id)) warnings.push(`${id} ${notReady(id)} – the run leaves it out`);
  if (!ready.length) errors.push(ask.feature !== null ? `no story of the feature '${ask.feature}' is ready` : "none of the selected stories is ready");
  for (const id of ready) {
    const missing = byId.get(id)!.openDeps.filter((dep) => !ready.includes(dep));
    if (!missing.length) continue;
    const why = missing.map((dep) => `${dep} (${byId.get(dep)?.status === "ready" ? "ready, but not selected" : notReady(dep)})`);
    errors.push(`${id} depends on ${why.join(", ")} – finish or select the dependency, or leave ${id} out`);
  }
  return { ids: ask.feature !== null ? ready : named, ready: ready.length, errors, warnings };
}

/** A line when the story limit ends the run before the selection is built, else null. */
export const limitWarning = (ready: number, maxStories: number): string | null =>
  ready > maxStories ? `${ready} stories are selected, but the run starts at most ${maxStories} – --max-stories raises the limit` : null;
