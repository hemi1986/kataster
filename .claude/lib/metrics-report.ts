/**
 * The metrics report – everything that is *derived* happens here, never in the stored entries:
 *
 *   - cost: raw tokens × `metrics.prices` in `.claude/project.json` (USD per million tokens, per model); a model
 *     without a price makes the cost unknown (–) and is listed as a warning
 *   - spec share: a feature's entries (`feature-<slug>.json`) are split across the stories that point to the
 *     feature (`feature: <slug>`, or the legacy `feature:<slug>` label), superseded stories excluded.
 *     **Key:** weight = number of Gherkin scenarios (domain stories) or acceptance checklist items (chore, task,
 *     tech task, spike). When every story has a weight > 0 the split is proportional to it; otherwise it is equal.
 *     A feature without stories stays undistributed.
 *   - size vs. actual: the stories' `size` against their total cost (own + spec share)
 *   - on another model (`asModel`): the same tokens at the prices of a model the caller names – a calculation, no forecast
 *   - trend: the stories in the order they were started, in groups – cost, tokens, requests and prompt size per story,
 *     and the tracked files of the repository at the end of each group
 */
import * as d from "./discovery.ts";
import * as e from "./engineering.ts";
import { flakySummary, readFlaky } from "./flaky.ts";
import { gitRaw } from "./git.ts";
import type { Entry, Price, PriceTable, ReviewRecord, RunStep, Tokens } from "./metrics.ts";
import { addTokens, cachedTokens, costOf, featureSlug, isStoryTarget, loadPrices, metricsFiles, PHASES, readMetricsFile, resolvePrice, STEP_KINDS, stepKind, totalTokens, uncachedTokens, UNASSIGNED, UNASSIGNED_POT_SINCE, withoutFixRound, zeroTokens } from "./metrics.ts";
import { canonicalModel, PRICES_AS_OF, TIERED } from "./model-prices.ts";

export interface Sum {
  tokens: Tokens;
  /** null when at least one entry could not be priced. */
  costUsd: number | null;
  agentMs: number;
  userWaitMs: number;
  entries: number;
  passes: number;
}
const zeroSum = (): Sum => ({ tokens: zeroTokens(), costUsd: 0, agentMs: 0, userWaitMs: 0, entries: 0, passes: 0 });

function addSum(a: Sum, b: Sum, factor = 1): Sum {
  const scaled: Tokens = {
    input: b.tokens.input * factor,
    output: b.tokens.output * factor,
    reasoning: b.tokens.reasoning * factor,
    cacheRead: b.tokens.cacheRead * factor,
    cacheWrite: b.tokens.cacheWrite * factor,
    cacheWrite1h: b.tokens.cacheWrite1h * factor,
  };
  return {
    tokens: addTokens(a.tokens, scaled),
    costUsd: a.costUsd === null || b.costUsd === null ? null : a.costUsd + b.costUsd * factor,
    agentMs: a.agentMs + b.agentMs * factor,
    userWaitMs: a.userWaitMs + b.userWaitMs * factor,
    entries: a.entries + b.entries,
    passes: a.passes + b.passes,
  };
}

/** Models without a price, and models priced from the built-in list – collected while entries are summed. */
interface Priced {
  unpriced: Set<string>;
  builtin: Set<string>;
}

function sumEntries(entries: Entry[], prices: PriceTable, priced: Priced): Sum {
  let s = zeroSum();
  const passes = new Set<string>();
  for (const x of entries) {
    const { price, builtin } = resolvePrice(prices, x.model, x.provider);
    // An entry without a model (the orchestrator's step on the harness's default model) has the harness's own figure, when
    // there is one. A 0 for tokens that were used is no figure (a subscription): it has no price, never "$0" (as in `summary.ts`).
    const own = x.model === null && x.harnessCostUsd !== null && !(x.harnessCostUsd === 0 && totalTokens(x.tokens) > 0);
    const cost = own ? x.harnessCostUsd : costOf(x.tokens, price);
    if (cost === null) priced.unpriced.add(x.provider && x.model ? `${x.provider}/${x.model}` : x.model ?? "?");
    else if (builtin && x.model && totalTokens(x.tokens) > 0) priced.builtin.add(canonicalModel(x.model));
    passes.add(x.phase === UNASSIGNED ? x.key : x.key.split("|").slice(0, 6).join("|"));
    s = addSum(s, { tokens: x.tokens, costUsd: cost, agentMs: x.agentMs, userWaitMs: x.userWaitMs, entries: 1, passes: 0 });
  }
  return { ...s, passes: passes.size };
}

/**
 * When the work of an entry began. The range of an unassigned entry starts where the session was finalised last – at
 * 1970 for the first time – so its end stands for it.
 */
const beganAt = (x: Entry): string => (x.phase === UNASSIGNED ? x.end : x.start);

/** A sum of costs; unknown as soon as one part is. */
const sumCost = (xs: (number | null)[]): number | null => xs.reduce<number | null>((s, x) => (s === null || x === null ? null : s + x), 0);
const mean = (xs: number[]): number => (xs.length ? xs.reduce((n, x) => n + x, 0) / xs.length : 0);
function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}

/**
 * The price behind `--as-model`: `<model>` or `<provider>/<model>`, looked up like the model of an entry
 * (`resolvePrice`) – the project's `metrics.prices` first, then the built-in list. A name without a price is an error:
 * a what-if on a guessed price would be worse than none.
 */
export function namedPrice(prices: PriceTable, name: string): { price: Price; builtin: boolean } {
  const at = name.indexOf("/");
  const { price, builtin } = at > 0 ? resolvePrice(prices, name.slice(at + 1), name.slice(0, at)) : resolvePrice(prices, name, null);
  if (!price) throw new Error(`--as-model '${name}' has no price – name a Claude model of the built-in list (.claude/lib/model-prices.ts) or a model of metrics.prices in .claude/project.json`);
  return { price, builtin };
}

/** `--as-model`: what the report's tokens cost at the prices of another model. */
export interface AsModel {
  model: string;
  /** Where its price comes from: the project's `metrics.prices`, or the built-in list. */
  source: "project" | "list";
  /** One row per part of the report: the stories (or the one story), a feature without stories, the sessions' pots. */
  rows: { label: string; actual: number | null; cost: number | null }[];
  total: { actual: number | null; cost: number | null };
}

/** What the trend needs of one story: its own entries (no spec share) and which of them are steps of `kataster staffellauf`. */
export interface TrendStory {
  entries: Entry[];
  costUsd: number | null;
  /** Keys of the entries that are one step of a run each – such an entry does not say how many requests it took. */
  stepKeys: Set<string>;
}

/** One group of the trend: stories started one after the other. */
export interface TrendRow {
  from: string;
  to: string;
  stories: number;
  meanCost: number | null;
  medianCost: number | null;
  meanUncached: number;
  meanCached: number;
  /** Requests to the model per story, and tokens sent per request (input, cache write, cache read) – null when no entry of the group counts requests. */
  meanRequests: number | null;
  meanPrompt: number | null;
  /** Tracked files of the repository at `to`; null outside a git repository or before its first commit. */
  files: number | null;
}

export const TREND_MIN_STORIES = 6;
const TREND_MAX_GROUPS = 8;

/**
 * The stories in the order they were started, cut into groups of equal size (at least three stories, at most eight
 * groups). Fewer than `TREND_MIN_STORIES` stories are no trend.
 */
export function trendOf(stories: TrendStory[], filesAt: (iso: string) => number | null): TrendRow[] {
  const started = stories
    .filter((s) => s.entries.length)
    .map((s) => ({ ...s, start: s.entries.map(beganAt).sort()[0], end: s.entries.map((x) => x.end).sort().reverse()[0] }))
    .sort((a, b) => a.start.localeCompare(b.start));
  if (started.length < TREND_MIN_STORIES) return [];
  const groups = Math.min(TREND_MAX_GROUPS, Math.floor(started.length / 3));
  const rows: TrendRow[] = [];
  for (let i = 0; i < groups; i++) {
    const part = started.slice(Math.round((i * started.length) / groups), Math.round(((i + 1) * started.length) / groups));
    const costs = part.map((s) => s.costUsd);
    const known = costs.every((c) => c !== null) ? (costs as number[]) : null;
    const tokens = part.map((s) => s.entries.reduce((t, x) => addTokens(t, x.tokens), zeroTokens()));
    // Requests are counted where a harness adapter read the messages; a step of a run is one entry for all its requests.
    const counted = part.map((s) => s.entries.filter((x) => !s.stepKeys.has(x.key) && x.messages > 0)).filter((list) => list.length);
    const requests = counted.flat().reduce((k, x) => k + x.messages, 0);
    const sent = counted.flat().reduce((k, x) => k + x.tokens.input + x.tokens.cacheWrite + x.tokens.cacheRead, 0);
    const to = part.map((s) => s.end).sort().reverse()[0];
    rows.push({
      from: part[0].start,
      to,
      stories: part.length,
      meanCost: known ? mean(known) : null,
      medianCost: known ? median(known) : null,
      meanUncached: mean(tokens.map(uncachedTokens)),
      meanCached: mean(tokens.map(cachedTokens)),
      meanRequests: requests ? requests / counted.length : null,
      meanPrompt: requests ? sent / requests : null,
      files: filesAt(to),
    });
  }
  return rows;
}

/** How many files the repository tracked at a point in time: the tree of the last commit before it. */
function trackedFilesAt(root: string, iso: string): number | null {
  const commit = gitRaw(root, ["rev-list", "-1", `--before=${iso}`, "HEAD"])?.trim();
  if (!commit) return null;
  const files = gitRaw(root, ["ls-tree", "-r", "--name-only", "-z", commit]);
  return files === null ? null : files.split("\0").filter(Boolean).length;
}

export interface StoryInfo {
  id: string;
  title: string;
  type: string;
  status: string;
  size: string | null;
  feature: string | null;
  weight: number;
}

function storyInfos(): Map<string, StoryInfo> {
  const out = new Map<string, StoryInfo>();
  for (const s of d.loadStories().parsed) {
    const id = d.storyId(s);
    if (!id) continue;
    const weight = d.hasScenarios(s.meta) ? d.scenarioTitlesIn(s.body).length : e.checklist(s).length;
    out.set(id, {
      id,
      title: String(s.meta.title ?? ""),
      type: String(s.meta.type ?? ""),
      status: String(s.meta.status ?? ""),
      size: typeof s.meta.size === "string" ? s.meta.size : null,
      feature: d.featureOf(s.meta),
      weight,
    });
  }
  return out;
}

export interface Distribution {
  feature: string;
  key: "scenarios/checklist" | "equal" | "none";
  sum: Sum;
  shares: { story: string; weight: number; fraction: number }[];
}

function distribute(feature: string, sum: Sum, stories: Map<string, StoryInfo>): Distribution {
  const members = [...stories.values()].filter((s) => s.feature === feature && s.status !== "superseded");
  if (!members.length) return { feature, key: "none", sum, shares: [] };
  const weighted = members.every((s) => s.weight > 0);
  const total = weighted ? members.reduce((n, s) => n + s.weight, 0) : members.length;
  return {
    feature,
    key: weighted ? "scenarios/checklist" : "equal",
    sum,
    shares: members.map((s) => ({ story: s.id, weight: s.weight, fraction: (weighted ? s.weight : 1) / total })),
  };
}

export interface ReportData {
  since: string | null;
  stories: {
    id: string;
    info: StoryInfo | null;
    own: Sum;
    unassigned: Sum;
    spec: Sum;
    total: Sum;
    /** With `asModel`: the story's total at that model's prices. */
    asCost?: number | null;
    phases: { phase: string; sum: Sum; models: string[] }[];
    /** Reviews recorded for the story (`story-metrics.ts review`), oldest first. */
    reviews: ReviewRecord[];
    /** The steps of the orchestrator's runs (`kataster staffellauf`) in the order they ran; empty for a story that was not built by one. */
    steps: StepRow[];
  }[];
  /** What the orchestrator's steps cost, over every story that has steps in the report; null when none has. */
  runs: RunSteps | null;
  features: (Distribution & { phases: { phase: string; sum: Sum; models: string[] }[] })[];
  /** Everything outside a phase, in the sessions' own pots (`unassigned.json`). */
  orphan: Sum;
  /** The same, per session: one row per run, oldest first. `start` is empty when the pot holds only the session's first range. */
  pots: { run: string; harness: string; start: string; end: string; sum: Sum }[];
  sizes: { size: string; stories: number; meanCost: number | null; medianCost: number | null; meanTokens: number; meanUncached: number; meanCached: number; meanAgentMs: number }[];
  /** The stories in the order they were started, in groups; empty for a report on one story, one feature or a list of stories, and for fewer than `TREND_MIN_STORIES`. */
  trend: TrendRow[];
  /** The same tokens at the prices of another model; null without `asModel`. */
  asModel: AsModel | null;
  /** Models that have no price in `metrics.prices` and none in the built-in list – their cost is unknown. */
  unpriced: string[];
  /** Models priced from the built-in list (`lib/model-prices.ts`), and the day that list is from. */
  listPriced: { models: string[]; asOf: string };
  /** Test files `verify.ts` found flaky (failed in the suite, green on their own), the most frequent first. */
  flaky: { file: string; times: number; last: string }[];
  warnings: string[];
}

/** A step of an orchestrator run with its model entry's sums; `sum` is null for the gates and the merge, and for a model step without an entry. */
export interface StepRow {
  step: RunStep;
  sum: Sum | null;
}

/** All steps of one kind (`STEP_KINDS`): what they cost, in tokens and in time without the wait for a limit. */
export interface KindRow {
  kind: string;
  steps: number;
  sum: Sum;
}

export interface RunSteps {
  kinds: KindRow[];
  stories: number;
  /** Of `stories`: those without an `implement` step after round 0. */
  withoutFixRound: number;
  /** Waiting for a rate limit, a usage limit or a provider – in none of the kinds' times. */
  waitMs: number;
}

const MODEL_KINDS = new Set<string>(["build", "fix", "code-reviewer", "acceptance-tester"]);

function runSteps(stories: { steps: StepRow[] }[]): RunSteps | null {
  const withSteps = stories.filter((s) => s.steps.length);
  if (!withSteps.length) return null;
  const sums = new Map<string, KindRow>();
  let waitMs = 0;
  for (const { step, sum } of withSteps.flatMap((s) => s.steps)) {
    const kind = stepKind(step);
    const waited = Math.min(step.ms, step.waitedMs ?? 0);
    waitMs += waited;
    // A model step whose entry is missing has a time and no tokens or cost; a gate or the merge costs nothing.
    const own = sum ?? { ...zeroSum(), costUsd: MODEL_KINDS.has(kind) ? null : 0, agentMs: step.ms - waited };
    const row = sums.get(kind) ?? { kind, steps: 0, sum: zeroSum() };
    row.steps += 1;
    row.sum = addSum(row.sum, own);
    sums.set(kind, row);
  }
  const order = [...STEP_KINDS as readonly string[], ...[...sums.keys()].filter((k) => !(STEP_KINDS as readonly string[]).includes(k))];
  return {
    kinds: order.flatMap((k) => (sums.has(k) ? [sums.get(k)!] : [])),
    stories: withSteps.length,
    withoutFixRound: withSteps.filter((s) => withoutFixRound(s.steps.map((x) => x.step))).length,
    waitMs,
  };
}

const phaseRank = (p: string): number => {
  const i = (PHASES as readonly string[]).indexOf(p);
  if (i !== -1) return i;
  if (p.startsWith("review-")) return (PHASES as readonly string[]).indexOf("fixes") - 0.5;
  return PHASES.length + 1;
};

function byPhase(entries: Entry[], prices: PriceTable, unpriced: Priced): { phase: string; sum: Sum; models: string[] }[] {
  const groups = new Map<string, Entry[]>();
  for (const x of entries) groups.set(x.phase, [...(groups.get(x.phase) ?? []), x]);
  return [...groups.entries()]
    .sort(([a], [b]) => phaseRank(a) - phaseRank(b) || a.localeCompare(b))
    .map(([phase, list]) => ({
      phase,
      sum: sumEntries(list, prices, unpriced),
      models: [...new Set(list.map((x) => x.model).filter((m): m is string => Boolean(m)))],
    }));
}

/** What a report covers. `extra` adds entries that are not in this checkout (a story branch that is not merged). */
export interface ReportOptions {
  story?: string;
  feature?: string;
  /** Only these stories (and the features they belong to). */
  stories?: string[];
  since?: string;
  /** Price everything a second time, at the prices of this model (`<model>` or `<provider>/<model>`). */
  asModel?: string;
  extra?: { entries: Entry[]; reviews: { target: string; review: ReviewRecord }[] };
}

export function buildReport(opts: ReportOptions): ReportData {
  const warnings: string[] = [];
  const { prices, errors } = loadPrices();
  warnings.push(...errors);
  const since = opts.since ? Date.parse(opts.since) : null;
  if (opts.since && (since === null || Number.isNaN(since))) throw new Error(`--since '${opts.since}' is not a date (YYYY-MM-DD)`);
  const other = opts.asModel ? namedPrice(prices, opts.asModel) : null;
  const asCost = (list: Entry[]): number | null => (other ? sumCost(list.map((x) => costOf(x.tokens, other.price))) : null);

  const byTarget = new Map<string, Entry[]>();
  const reviewsOf = new Map<string, ReviewRecord[]>();
  const stepsOf = new Map<string, RunStep[]>();
  const seen = new Set<string>();
  let unclosed = 0;
  const add = (x: Entry): void => {
    // An entry of an unmerged branch may be in this checkout as well once the branch is merged: count it once.
    const id = `${x.target}\0${x.key}`;
    if (seen.has(id) || (since !== null && Date.parse(beganAt(x)) < since)) return;
    seen.add(id);
    if (x.unclosed) unclosed += 1;
    byTarget.set(x.target, [...(byTarget.get(x.target) ?? []), x]);
  };
  const addReview = (target: string, r: ReviewRecord): void => {
    if (since !== null && Date.parse(r.at) < since) return;
    const list = reviewsOf.get(target) ?? [];
    if (!list.some((x) => x.key === r.key)) reviewsOf.set(target, [...list, r]);
  };
  const addStep = (target: string, x: RunStep): void => {
    if (since !== null && Date.parse(x.startedAt) < since) return;
    const list = stepsOf.get(target) ?? [];
    if (!list.some((y) => y.run === x.run && y.n === x.n)) stepsOf.set(target, [...list, x]);
  };
  for (const path of metricsFiles()) {
    const file = readMetricsFile(path);
    if (!file) continue;
    file.entries.forEach(add);
    for (const r of file.reviews ?? []) addReview(file.target, r);
    for (const x of file.steps ?? []) addStep(file.target, x);
  }
  opts.extra?.entries.forEach(add);
  for (const { target, review } of opts.extra?.reviews ?? []) addReview(target, review);
  const stories = storyInfos();
  const unpriced: Priced = { unpriced: new Set<string>(), builtin: new Set<string>() };

  const features: ReportData["features"] = [];
  const asFeature = new Map<string, number | null>();
  for (const [target, list] of byTarget) {
    const slug = featureSlug(target);
    if (!slug) continue;
    asFeature.set(slug, asCost(list));
    features.push({ ...distribute(slug, sumEntries(list, prices, unpriced), stories), phases: byPhase(list, prices, unpriced) });
  }
  const specOf = (id: string): Sum => {
    let s = zeroSum();
    for (const f of features) {
      const share = f.shares.find((x) => x.story === id);
      if (share) s = addSum(s, { ...f.sum, entries: 0, passes: 0 }, share.fraction);
    }
    return s;
  };

  const ids = new Set<string>([...byTarget.keys(), ...reviewsOf.keys(), ...stepsOf.keys()].filter(isStoryTarget));
  for (const f of features) for (const s of f.shares) ids.add(s.story);
  const storyRows: ReportData["stories"] = [...ids].sort().map((id) => {
    const list = byTarget.get(id) ?? [];
    const own = sumEntries(list.filter((x) => x.phase !== UNASSIGNED), prices, unpriced);
    const unassigned = sumEntries(list.filter((x) => x.phase === UNASSIGNED), prices, unpriced);
    const spec = specOf(id);
    const reviews = [...(reviewsOf.get(id) ?? [])].sort((a, b) => a.at.localeCompare(b.at));
    const byKey = new Map(list.map((x) => [x.key, x]));
    const steps = (stepsOf.get(id) ?? []).map((step): StepRow => {
      const entry = byKey.get(`${step.run}|${step.n}`);
      return { step, sum: entry ? sumEntries([entry], prices, unpriced) : null };
    });
    const shares = features.flatMap((f) => f.shares.filter((x) => x.story === id).map((x) => { const c = asFeature.get(f.feature) ?? null; return c === null ? null : c * x.fraction; }));
    return {
      id, info: stories.get(id) ?? null, own, unassigned, spec, total: addSum(addSum(own, unassigned), spec),
      ...(other ? { asCost: sumCost([asCost(list), ...shares]) } : {}),
      phases: byPhase(list, prices, unpriced), reviews, steps,
    };
  });

  const potEntries = byTarget.get(UNASSIGNED) ?? [];
  const orphan = sumEntries(potEntries, prices, unpriced);
  const byRun = new Map<string, Entry[]>();
  for (const x of potEntries) byRun.set(x.run, [...(byRun.get(x.run) ?? []), x]);
  const pots = [...byRun].map(([run, list]) => ({
    run,
    harness: list[0].harness,
    // The first range of a session starts at 1970: when the session began is not known then.
    start: list.map((x) => x.start).filter((at) => at >= "2000").sort()[0] ?? "",
    end: list.map((x) => x.end).sort().reverse()[0],
    sum: sumEntries(list, prices, unpriced),
  })).sort((a, b) => (a.start || a.end).localeCompare(b.start || b.end) || a.run.localeCompare(b.run));

  const SIZE_ORDER = ["XS", "S", "M", "L", "XL", "–"];
  const sizes = SIZE_ORDER.map((size) => {
    const rows = storyRows.filter((r) => (r.info?.size ?? "–") === size && (r.total.entries > 0 || totalTokens(r.total.tokens) > 0));
    const costs = rows.map((r) => r.total.costUsd);
    const known = costs.every((c) => c !== null) ? (costs as number[]) : null;
    return {
      size,
      stories: rows.length,
      meanCost: known && known.length ? mean(known) : null,
      medianCost: known && known.length ? median(known) : null,
      meanTokens: mean(rows.map((r) => totalTokens(r.total.tokens))),
      meanUncached: mean(rows.map((r) => uncachedTokens(r.total.tokens))),
      meanCached: mean(rows.map((r) => cachedTokens(r.total.tokens))),
      meanAgentMs: mean(rows.map((r) => r.total.agentMs)),
    };
  }).filter((s) => s.stories > 0);

  if (unpriced.unpriced.size) warnings.push(`no price for: ${[...unpriced.unpriced].sort().join(", ")} – their cost shows as –; add them to metrics.prices in .claude/project.json`);
  const tiered = [...unpriced.builtin].filter((x) => TIERED.has(x));
  if (tiered.length) warnings.push(`${tiered.join(", ")}: priced at the rate for prompts up to 100,000 tokens – a longer prompt costs more, and an entry does not say which it was`);
  // Entries written before the session pot existed: the work of every stream between its phases sat on the story marked last.
  const oldRule = storyRows.reduce((k, r) => k + (byTarget.get(r.id) ?? []).filter((x) => x.phase === UNASSIGNED && x.recorded.slice(0, 10) < UNASSIGNED_POT_SINCE).length, 0);
  if (oldRule) warnings.push(`${oldRule} unassigned ${oldRule === 1 ? "entry was" : "entries were"} recorded before ${UNASSIGNED_POT_SINCE}, when the pot of a whole session went to the story marked last – those stories carry work of other stories. From then on only a worker's work between its phases stays on its story; the rest is in the session pots (unassigned.json)`);
  if (unclosed) warnings.push(`${unclosed} entries come from phases still open when their session ended (end = last activity)`);
  for (const f of features) if (f.key === "none") warnings.push(`feature:${f.feature} has no stories that point to it – its spec cost is not distributed`);

  let storyOut = storyRows;
  let featureOut = features;
  if (opts.story) storyOut = storyRows.filter((r) => r.id === opts.story);
  if (opts.stories) {
    const wanted = new Set(opts.stories);
    storyOut = storyRows.filter((r) => wanted.has(r.id));
    featureOut = features.filter((f) => f.shares.some((x) => wanted.has(x.story)));
  }
  if (opts.feature) {
    featureOut = features.filter((f) => f.feature === opts.feature);
    storyOut = storyRows.filter((r) => r.info?.feature === opts.feature);
  }
  const flaky = flakySummary(readFlaky(d.ROOT), since);
  const listPriced = { models: [...unpriced.builtin].sort(), asOf: PRICES_AS_OF };
  const whole = !opts.story && !opts.feature && !opts.stories;
  const trend = whole
    ? trendOf(
        storyRows.map((r) => ({ entries: byTarget.get(r.id) ?? [], costUsd: addSum(r.own, r.unassigned).costUsd, stepKeys: new Set(r.steps.map((x) => `${x.step.run}|${x.step.n}`)) })),
        (iso) => trackedFilesAt(d.ROOT, iso),
      )
    : [];
  let asModel: AsModel | null = null;
  if (other && opts.asModel) {
    const rows: AsModel["rows"] = [];
    if (storyOut.length) {
      rows.push({
        label: opts.story ?? `${storyOut.length} ${storyOut.length === 1 ? "story" : "stories"}`,
        actual: sumCost(storyOut.map((r) => r.total.costUsd)),
        cost: sumCost(storyOut.map((r) => r.asCost ?? null)),
      });
    }
    // A feature nobody points to is in no story's share; the sessions' pots belong to the whole report only.
    for (const f of featureOut) if (f.key === "none") rows.push({ label: `feature:${f.feature} (no stories)`, actual: f.sum.costUsd, cost: asFeature.get(f.feature) ?? null });
    if (whole && orphan.entries) rows.push({ label: "outside every phase", actual: orphan.costUsd, cost: asCost(potEntries) });
    asModel = { model: opts.asModel, source: other.builtin ? "list" : "project", rows, total: { actual: sumCost(rows.map((x) => x.actual)), cost: sumCost(rows.map((x) => x.cost)) } };
  }
  return { since: opts.since ?? null, stories: storyOut, runs: runSteps(storyOut), features: featureOut, orphan, pots, sizes, trend, asModel, unpriced: [...unpriced.unpriced].sort(), listPriced, flaky, warnings };
}

// --------------------------------------------------------------------------
// Rendering
// --------------------------------------------------------------------------
const n = (x: number): string => {
  const v = Math.round(x);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 10_000) return `${(v / 1000).toFixed(0)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
};
const usd = (x: number | null): string => (x === null ? "–" : `$${x.toFixed(2)}`);
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

function table(head: string[], rows: string[][], right = new Set<number>()): string {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) => `| ${cells.map((c, i) => (right.has(i) ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join(" | ")} |`;
  return [line(head), `|${widths.map((w, i) => (right.has(i) ? `${"-".repeat(w + 1)}:` : "-".repeat(w + 2))).join("|")}|`, ...rows.map(line)].join("\n");
}

const tokenCells = (s: Sum): string[] => [n(s.tokens.input), n(s.tokens.output), n(s.tokens.cacheRead), n(s.tokens.cacheWrite)];
/** Uncached and cached tokens, as two cells: a sum of both says little – the cached ones cost a fraction. */
const splitCells = (t: Tokens): string[] => [n(uncachedTokens(t)), n(cachedTokens(t))];
const SPLIT_HEAD = ["Uncached", "Cached"];
/** What the two token columns hold, and whose prices the cost columns use. */
export function tokenLegend(r: Pick<ReportData, "listPriced">): string {
  const prices = r.listPriced.models.length
    ? ` Cost of ${r.listPriced.models.join(", ")}: the API list prices of ${r.listPriced.asOf} – not what a subscription or a negotiated rate bills; \`metrics.prices\` in \`.claude/project.json\` overrides a model.`
    : "";
  return `Tokens: **Uncached** = input, cache writes and output; **Cached** = read from the prompt cache.${prices}`;
}

function phaseTable(phases: { phase: string; sum: Sum; models: string[] }[], extra: { label: string; sum: Sum }[] = []): string {
  const rows = phases.map((p) => [p.phase, String(p.sum.passes), p.models.join(", ") || "–", ...tokenCells(p.sum), usd(p.sum.costUsd), duration(p.sum.agentMs), duration(p.sum.userWaitMs)]);
  for (const x of extra) rows.push([x.label, "", "", ...tokenCells(x.sum), usd(x.sum.costUsd), duration(x.sum.agentMs), duration(x.sum.userWaitMs)]);
  return table(["Phase", "Passes", "Models", "Input", "Output", "Cache read", "Cache write", "Cost", "Agent", "Wait"], rows, new Set([1, 3, 4, 5, 6, 7, 8, 9]));
}

/** The overview table: one row per story with its cost, tokens and times; `asModel` adds the total at that model's prices. */
export function storiesTable(rows: ReportData["stories"], asModel?: string): string {
  // Work of a worker between its phases; shown only where there is some.
  const legacy = rows.some((s) => s.unassigned.entries > 0);
  const cells = (s: ReportData["stories"][number]): string[] => [
    s.id, s.info?.size ?? "–", s.info?.status ?? "?", usd(s.own.costUsd), ...(legacy ? [usd(s.unassigned.costUsd)] : []), usd(s.spec.costUsd), usd(s.total.costUsd),
    ...(asModel ? [usd(s.asCost ?? null)] : []), ...splitCells(s.total.tokens), duration(s.total.agentMs), duration(s.total.userWaitMs),
  ];
  const head = ["Story", "Size", "Status", "Own", ...(legacy ? ["Unassigned"] : []), "Spec share", "Total", ...(asModel ? [`On ${asModel}`] : []), ...SPLIT_HEAD, "Agent", "Wait"];
  return table(head, rows.map(cells), new Set(head.map((_, i) => i).filter((i) => i >= 3)));
}

/** `--as-model`: the parts of the report at their actual cost and at the other model's prices. */
export function asModelSection(a: AsModel): string[] {
  const of = (x: { actual: number | null; cost: number | null }): string => (x.actual === null || x.cost === null || x.actual <= 0 ? "–" : `${Math.round((x.cost / x.actual) * 100)}%`);
  const row = (label: string, x: { actual: number | null; cost: number | null }): string[] => [label, usd(x.actual), usd(x.cost), of(x)];
  return [
    `## On \`${a.model}\``,
    "",
    `The same tokens at the prices of \`${a.model}\` (${a.source === "list" ? `API list prices of ${PRICES_AS_OF}` : "`metrics.prices`"}). A calculation, not a forecast: another model takes other steps, counts tokens differently and reads a different share from the cache.`,
    "",
    table(["", "Actual", `On ${a.model}`, "Of actual"], [...a.rows.map((x) => row(x.label, x)), ...(a.rows.length > 1 ? [row("total", a.total)] : [])], new Set([1, 2, 3])),
    "",
  ];
}

/** The trend: one row per group of stories, oldest first. */
export function trendSection(rows: TrendRow[]): string[] {
  const files = rows.some((x) => x.files !== null);
  const requests = rows.some((x) => x.meanRequests !== null);
  const day = (iso: string): string => iso.slice(0, 10);
  const head = ["From", "To", "Stories", "Ø cost", "Median cost", "Ø uncached", "Ø cached", ...(requests ? ["Ø requests", "Ø prompt"] : []), ...(files ? ["Files"] : [])];
  return [
    "## Trend",
    "",
    `Stories in the order they were started, in ${rows.length} groups – their own work, without the spec share.${requests ? " **Ø prompt** is what one request sends to the model (input, cache write, cache read): when it rises, the context grows; when **Ø requests** rises, a story takes more steps." : ""}${files ? " **Files** are the tracked files of the repository at the end of the group." : ""}`,
    "",
    table(
      head,
      rows.map((x) => [
        day(x.from), day(x.to), String(x.stories), usd(x.meanCost), usd(x.medianCost), n(x.meanUncached), n(x.meanCached),
        ...(requests ? [x.meanRequests === null ? "–" : n(x.meanRequests), x.meanPrompt === null ? "–" : n(x.meanPrompt)] : []),
        ...(files ? [x.files === null ? "–" : String(x.files)] : []),
      ]),
      new Set(head.map((_, i) => i).filter((i) => i >= 2)),
    ),
    "",
    ...(requests && rows.some((x) => x.meanRequests === null) ? ["A step of `kataster staffellauf` reports its tokens as one sum, so a group built only by runs has no requests and no prompt size.", ""] : []),
  ];
}

/** Reviews with their verdict and findings per severity; `story` adds the story column. */
export function reviewsTable(rows: { story?: string; review: Pick<ReviewRecord, "agent" | "verdict" | "blocker" | "major" | "minor" | "question" | "at"> }[]): string {
  const withStory = rows.some((r) => r.story);
  return table(
    [...(withStory ? ["Story"] : []), "Reviewer", "Verdict", "Blocker", "Major", "Minor", "Question", "Date"],
    rows.map(({ story, review: v }) => [...(withStory ? [story ?? ""] : []), v.agent, v.verdict.replaceAll("-", " "), String(v.blocker), String(v.major), String(v.minor), String(v.question), v.at.slice(0, 10)]),
    new Set(withStory ? [3, 4, 5, 6] : [2, 3, 4, 5]),
  );
}

/** The steps of one story: what ran in which round, with its model, tokens, cost, time (without the wait) and result. */
export function stepsTable(rows: StepRow[]): string {
  return table(
    ["#", "Step", "Round", "Model", ...SPLIT_HEAD, "Cost", "Time", "Wait", "Result"],
    rows.map(({ step: x, sum }) => [
      String(x.n), x.step, String(x.round), x.model ?? "–",
      ...(sum ? splitCells(sum.tokens) : ["–", "–"]), sum ? usd(sum.costUsd) : "–",
      duration(x.ms - Math.min(x.ms, x.waitedMs ?? 0)), x.waitedMs ? duration(x.waitedMs) : "–", x.result,
    ]),
    new Set([0, 2, 4, 5, 6, 7, 8]),
  );
}

/** What each kind of step cost over every story that has steps, with its share of the cost and of the time. */
export function kindsTable(r: RunSteps): string {
  const total = r.kinds.reduce((s, k) => addSum(s, k.sum), zeroSum());
  const share = (part: number | null, whole: number | null): string => (part === null || whole === null || whole <= 0 ? "–" : `${Math.round((part / whole) * 100)}%`);
  const cells = (label: string, steps: number, s: Sum): string[] => [label, String(steps), usd(s.costUsd), share(s.costUsd, total.costUsd), ...splitCells(s.tokens), duration(s.agentMs), share(s.agentMs, total.agentMs)];
  return table(
    ["Kind", "Steps", "Cost", "Share", ...SPLIT_HEAD, "Time", "Share"],
    [...r.kinds.map((k) => cells(k.kind, k.steps, k.sum)), cells("total", r.kinds.reduce((n, k) => n + k.steps, 0), total)],
    new Set([1, 2, 3, 4, 5, 6, 7]),
  );
}

export function renderReport(r: ReportData, opts: { story?: string; feature?: string }): string {
  const out: string[] = [];
  const title = opts.story ? `Metrics – ${opts.story}` : opts.feature ? `Metrics – feature:${opts.feature}` : "Metrics";
  out.push(`# ${title}${r.since ? ` (since ${r.since})` : ""}`, "");

  if (opts.story) {
    const s = r.stories[0];
    if (!s) {
      out.push(`No metrics for ${opts.story}.`);
    } else {
      out.push(`${s.info ? `${s.info.title} · ${s.info.type} · size ${s.info.size ?? "–"} · ${s.info.status}` : "story file not found"}`, "");
      const own = s.phases.filter((p) => p.phase !== UNASSIGNED);
      const extra = s.unassigned.entries ? [{ label: UNASSIGNED, sum: s.unassigned }] : [];
      const feat = s.info?.feature ? r.features.find((f) => f.feature === s.info!.feature) : undefined;
      const share = feat?.shares.find((x) => x.story === s.id);
      if (feat && share) extra.push({ label: `spec share (feature:${feat.feature}, ${feat.key}, ${(share.fraction * 100).toFixed(0)}%)`, sum: s.spec });
      extra.push({ label: "total", sum: s.total });
      out.push(phaseTable(own, extra), "");
      if (r.asModel) out.push(...asModelSection(r.asModel));
      if (s.steps.length) out.push("## Steps", "", stepsTable(s.steps), "");
      if (s.reviews.length) out.push("## Reviews", "", reviewsTable(s.reviews.map((review) => ({ review }))), "");
    }
  } else {
    if (r.stories.length) {
      out.push("## Stories", "", storiesTable(r.stories, r.asModel?.model), "");
    }
    if (r.asModel?.rows.length) out.push(...asModelSection(r.asModel));
    if (r.runs && !opts.feature) {
      out.push(
        "## Steps of `kataster staffellauf`",
        "",
        `${r.runs.stories} ${r.runs.stories === 1 ? "story" : "stories"}, ${r.runs.withoutFixRound} of them without a fix round (${Math.round((r.runs.withoutFixRound / r.runs.stories) * 100)}%). Time is without the wait for a limit.`,
        "",
        kindsTable(r.runs),
        "",
      );
      if (r.runs.waitMs > 0) out.push(`Waiting for a rate limit, a usage limit or a provider: ${duration(r.runs.waitMs)} – in none of the times above.`, "");
    }
    if (r.features.length) {
      out.push("## Features (spec cost)", "");
      out.push(
        table(
          ["Feature", "Stories", "Key", "Cost", ...SPLIT_HEAD, "Agent", "Wait"],
          r.features.map((f) => [`feature:${f.feature}`, String(f.shares.length), f.key, usd(f.sum.costUsd), ...splitCells(f.sum.tokens), duration(f.sum.agentMs), duration(f.sum.userWaitMs)]),
          new Set([1, 3, 4, 5, 6, 7]),
        ),
        "",
      );
      if (opts.feature) {
        for (const f of r.features) {
          out.push(phaseTable(f.phases), "");
          if (f.shares.length) {
            out.push(
              table(
                ["Story", "Weight", "Share", "Spec share"],
                f.shares.map((x) => [x.story, String(x.weight), `${(x.fraction * 100).toFixed(0)}%`, usd(f.sum.costUsd === null ? null : f.sum.costUsd * x.fraction)]),
                new Set([1, 2, 3]),
              ),
              "",
            );
          }
        }
      }
    }
    if (!opts.feature && r.orphan.entries) {
      out.push(
        "## Outside every phase (unassigned.json)",
        "",
        "Work of a session that no story's phase covers – talking to the user, planning, bookkeeping between two stories. It counts for no story.",
        "",
        table(
          ["Session", "Harness", "From", "To", "Cost", ...SPLIT_HEAD, "Agent", "Wait"],
          [
            ...r.pots.map((p) => [p.run, p.harness, p.start ? p.start.slice(0, 16).replace("T", " ") : "–", p.end.slice(0, 16).replace("T", " "), usd(p.sum.costUsd), ...splitCells(p.sum.tokens), duration(p.sum.agentMs), duration(p.sum.userWaitMs)]),
            ...(r.pots.length > 1 ? [["total", "", "", "", usd(r.orphan.costUsd), ...splitCells(r.orphan.tokens), duration(r.orphan.agentMs), duration(r.orphan.userWaitMs)]] : []),
          ],
          new Set([4, 5, 6, 7, 8]),
        ),
        "",
      );
    }
    if (r.sizes.length) {
      out.push("## Size vs. actual", "");
      out.push(
        table(
          ["Size", "Stories", "Ø cost", "Median cost", "Ø uncached", "Ø cached", "Ø agent time"],
          r.sizes.map((s) => [s.size, String(s.stories), usd(s.meanCost), usd(s.medianCost), n(s.meanUncached), n(s.meanCached), duration(s.meanAgentMs)]),
          new Set([1, 2, 3, 4, 5, 6]),
        ),
        "",
      );
    }
    if (r.trend.length) out.push(...trendSection(r.trend));
    if (!r.stories.length && !r.features.length && !r.orphan.entries) out.push("No metrics yet – `docs/stories/metrics/` is empty.", "");
    else out.push(tokenLegend(r), "");
  }
  if (!opts.story && !opts.feature && r.flaky.length) {
    out.push(
      "## Flaky tests",
      "",
      "Failed in a `verify.ts` run and were green on their own. Each one costs every run a retry – and hides a real failure the day it is one.",
      "",
      table(["Test file", "Times", "Last"], r.flaky.map((x) => [x.file, String(x.times), x.last.slice(0, 10)]), new Set([1])),
      "",
    );
  }
  if (r.warnings.length) out.push("## Warnings", "", ...r.warnings.map((w) => `- ${w}`), "");
  return out.join("\n");
}
