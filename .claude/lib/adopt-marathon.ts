/**
 * The adopt marathon: which slices of a repository are drafted, in what order, and the transitions of the run that
 * drafts them.
 *
 * A draft builds on the drafts before it, so the order is upstream first and decided here, not by a model. Pure
 * functions: the repository map, the edges between its concept clusters and the resolved scopes come in, the plan
 * comes out, and the same input in any order gives the same plan. The run is the same: the state and the facts come
 * in, the next state comes out (`adopt-state.ts` is the only writer of the file). Nothing here reads a file or a
 * clock, and no function changes what it was given.
 */
import { impactOf, orderQuestions, questionState, type Question, type QuestionStore } from "./adopt-questions.ts";
import { schemaErrors } from "./json-schema.ts";
import { MarathonError } from "./marathon.ts";
import type { RepoMap, RepoPackage } from "./repo.ts";
import type { ClusterEdge, SliceSuggestion } from "./slices.ts";

export interface SliceUnit {
  /** Kebab-case, unique in the run. */
  slug: string;
  kind: "package" | "cluster" | "repository";
  /** Package path, cluster name or ".". */
  target: string;
  /** Path of the one shared library that rides along. */
  library?: string;
  /** Slugs of the upstream units. */
  dependsOn: string[];
}

export interface PlannedSlice extends SliceUnit {
  position: number;
  /** Why it stands here. */
  reasons: string[];
  /** Planned before these although it depends on them. */
  cycleWith?: string[];
  files: number;
  layers: string[];
  lenses: 3 | 5;
}

export interface AdoptionPlan {
  slices: PlannedSlice[];
  left: { slug: string; reason: string }[];
  layered: boolean;
  /** What the order could not take into account. */
  notes: string[];
}

/** What resolving the scope of one unit found. */
export interface ScopeFacts {
  files: number;
  seeds: number;
  truncated: boolean;
  layers: string[];
}

export interface PlanInput {
  map: RepoMap;
  clusterEdges: ClusterEdge[];
  /** Slugs drafted in an earlier run and not adopted. */
  drafted: string[];
  /** By slug. A unit without an entry has no scope. */
  scopes: Record<string, ScopeFacts>;
}

/** A unit with what only the planner needs. */
interface Candidate extends SliceUnit {
  isLibrary: boolean;
  adopted: boolean;
  /** Adoption ranking for a package, cluster score for a cluster. */
  score: number;
}

/** Languages whose imports the cluster edges cannot be read from. */
const UNREAD_LANGUAGES: Record<string, string> = {
  go: "Go", rs: "Rust", py: "Python", java: "Java", kt: "Kotlin", cs: "C#", php: "PHP", rb: "Ruby",
};

/** Manifests (and Bazel's BUILD files) whose internal dependencies the repository map does not read. */
const UNREAD_MANIFESTS = new Set(["pom.xml", "build.gradle", "build.gradle.kts", "setup.py", "Gemfile", "BUILD", "BUILD.bazel"]);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort(compare);

function kebab(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** `libs/shared-kernel` → `shared-kernel`, the whole path when the short name is taken, then a number. */
export function sliceSlug(target: string, taken: ReadonlySet<string> = new Set()): string {
  const short = kebab(target.split("/").pop() ?? "") || (target === "." ? "repository" : "slice");
  if (!taken.has(short)) return short;
  const long = kebab(target) || short;
  if (!taken.has(long)) return long;
  let n = 2;
  while (taken.has(`${long}-${n}`)) n += 1;
  return `${long}-${n}`;
}

/** Short names that two targets share are given to neither, so a slug does not depend on which came first. */
function assignSlugs(targets: string[]): string[] {
  const short = targets.map((target) => sliceSlug(target));
  const taken = new Set(short.filter((name, i) => short.indexOf(name) !== i));
  return targets.map((target) => {
    const slug = sliceSlug(target, taken);
    taken.add(slug);
    return slug;
  });
}

const isLibrary = (pkg: RepoPackage): boolean => pkg.role !== "layer" && (pkg.role === "shared" || pkg.kind === "library");

/** Concept clusters with code. An adoption of an ad-hoc scope is recorded without files and is no cluster. */
const clustersOf = (map: RepoMap): SliceSuggestion[] =>
  (map.slices ?? []).filter((slice) => slice.files.length > 0).sort((a, b) => compare(a.name, b.name));

function isLayered(map: RepoMap): boolean {
  return map.packages.some((pkg) => pkg.role === "layer") || (!map.tooling.monorepo && clustersOf(map).length >= 2);
}

function packageOf(map: RepoMap, file: string): RepoPackage | undefined {
  return map.packages
    .filter((pkg) => pkg.path === "." || file.startsWith(`${pkg.path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

function candidates(map: RepoMap, edges: ClusterEdge[], drafted: ReadonlySet<string>): Candidate[] {
  const layered = isLayered(map);
  const packages = [...map.packages].sort((a, b) => compare(a.path, b.path));
  const clusters = layered ? clustersOf(map) : [];

  if (!map.tooling.monorepo && !layered && (packages.length <= 1 || !clustersOf(map).length)) {
    const adopted = packages.length > 0 && packages.every((pkg) => pkg.adopted);
    return [{ slug: sliceSlug("."), kind: "repository", target: ".", dependsOn: [], isLibrary: false, adopted, score: 0 }];
  }

  const unitPackages = packages.filter((pkg) => (layered ? isLibrary(pkg) : pkg.role !== "layer"));
  const slugs = assignSlugs([...unitPackages.map((pkg) => pkg.path), ...clusters.map((cluster) => cluster.name)]);
  const packageSlug = new Map(unitPackages.map((pkg, i) => [pkg.name, slugs[i]]));
  const clusterSlug = new Map(clusters.map((cluster, i) => [cluster.name, slugs[unitPackages.length + i]]));
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const upstream = (names: string[], own: string): string[] =>
    sorted(names.map((name) => packageSlug.get(name)).filter((slug): slug is string => slug !== undefined && slug !== own));

  const units: Candidate[] = unitPackages.map((pkg) => ({
    slug: packageSlug.get(pkg.name)!,
    kind: "package",
    target: pkg.path,
    dependsOn: upstream(pkg.internalDeps, packageSlug.get(pkg.name)!),
    isLibrary: isLibrary(pkg),
    adopted: pkg.adopted,
    score: map.ranking.find((entry) => entry.path === pkg.path)?.score ?? 0,
  }));

  for (const cluster of clusters) {
    const slug = clusterSlug.get(cluster.name)!;
    // A cluster has no manifest: it uses the libraries that the packages holding its files depend on.
    const hosts = cluster.files.map((file) => packageOf(map, file)).filter((pkg): pkg is RepoPackage => pkg !== undefined);
    const libraries = upstream(hosts.flatMap((pkg) => byName.get(pkg.name)?.internalDeps ?? []), slug);
    const others = edges
      .filter((edge) => edge.cluster === cluster.name && edge.dependsOn !== cluster.name)
      .map((edge) => clusterSlug.get(edge.dependsOn))
      .filter((other): other is string => other !== undefined);
    units.push({
      slug,
      kind: "cluster",
      target: cluster.name,
      dependsOn: sorted([...libraries, ...others]),
      isLibrary: false,
      adopted: cluster.adopted === true,
      score: cluster.score,
    });
  }

  return rideAlong(units, drafted);
}

/**
 * A library that exactly one open unit uses is that unit's "at most one shared library" instead of a slice of its
 * own. It never rides with another library, and a unit takes one: the best ranked.
 */
function rideAlong(units: Candidate[], drafted: ReadonlySet<string>): Candidate[] {
  const open = (unit: Candidate): boolean => !unit.adopted && !drafted.has(unit.slug);
  const bySlug = new Map(units.map((unit) => [unit.slug, unit]));
  const libraries = units
    .filter((unit) => unit.isLibrary && open(unit))
    .sort((a, b) => b.score - a.score || compare(a.slug, b.slug));

  for (const library of libraries) {
    const consumers = units.filter((unit) => bySlug.has(unit.slug) && !unit.adopted && unit.dependsOn.includes(library.slug));
    const [consumer] = consumers;
    if (consumers.length !== 1 || consumer.isLibrary || consumer.library) continue;
    consumer.library = library.target;
    consumer.dependsOn = sorted([...consumer.dependsOn, ...library.dependsOn])
      .filter((slug) => slug !== library.slug && slug !== consumer.slug);
    bySlug.delete(library.slug);
    for (const unit of units) {
      if (unit.dependsOn.includes(library.slug)) unit.dependsOn = unit.dependsOn.filter((slug) => slug !== library.slug);
    }
  }
  return units.filter((unit) => bySlug.has(unit.slug));
}

/** Every unit of the repository, adopted ones included. */
export function sliceUnits(map: RepoMap, clusterEdges: ClusterEdge[]): { units: SliceUnit[]; layered: boolean } {
  const units = candidates(map, clusterEdges, new Set()).map(({ slug, kind, target, library, dependsOn }) => ({
    slug,
    kind,
    target,
    ...(library ? { library } : {}),
    dependsOn,
  }));
  return { units, layered: isLayered(map) };
}

/** Everything upstream of a unit among the open ones. */
function reachable(from: string, open: ReadonlyMap<string, Candidate>): Set<string> {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length) {
    for (const next of open.get(queue.pop()!)!.dependsOn) {
      if (!open.has(next) || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

/** Upstream first (Kahn). A cycle is cut inside the cycle, never at a unit that merely sits below one. */
function order(units: Candidate[]): { unit: Candidate; cycleWith: string[] }[] {
  const open = new Map(units.map((unit) => [unit.slug, unit]));
  const dependents = new Map(units.map((unit) => [unit.slug, units.filter((u) => u.dependsOn.includes(unit.slug)).length]));
  const waiting = (unit: Candidate): string[] => unit.dependsOn.filter((slug) => open.has(slug));
  const preferred = (a: Candidate, b: Candidate): number =>
    Number(b.isLibrary) - Number(a.isLibrary)
    || dependents.get(b.slug)! - dependents.get(a.slug)!
    || b.score - a.score
    || compare(a.slug, b.slug);

  const out: { unit: Candidate; cycleWith: string[] }[] = [];
  while (open.size) {
    let [unit] = [...open.values()].filter((u) => !waiting(u).length).sort(preferred);
    if (!unit) {
      [unit] = [...open.values()]
        .filter((u) => [...reachable(u.slug, open)].every((other) => reachable(other, open).has(u.slug)))
        .sort((a, b) => waiting(a).length - waiting(b).length || preferred(a, b));
    }
    out.push({ unit, cycleWith: waiting(unit) });
    open.delete(unit.slug);
  }
  return out;
}

function unreadNote(map: RepoMap, slices: PlannedSlice[]): string[] {
  const planned = slices.filter((slice) => slice.kind === "cluster").map((slice) => slice.target);
  if (planned.length < 2) return [];
  const languages = sorted(
    clustersOf(map)
      .filter((cluster) => planned.includes(cluster.name))
      .flatMap((cluster) => cluster.files)
      .map((file) => UNREAD_LANGUAGES[file.slice(file.lastIndexOf(".") + 1)])
      .filter((language) => language !== undefined),
  );
  return languages.length ? [`no dependency order: imports of ${languages.join(", ")} are not read`] : [];
}

function unreadManifestNote(map: RepoMap, slices: PlannedSlice[]): string[] {
  if (slices.length < 2) return [];
  const planned = new Set(slices.filter((slice) => slice.kind === "package").map((slice) => slice.target));
  const manifests = sorted(
    map.packages
      .filter((pkg) => planned.has(pkg.path))
      .map((pkg) => pkg.manifest.split("/").pop() ?? "")
      .filter((name) => UNREAD_MANIFESTS.has(name)),
  );
  return manifests.length ? [`no dependency order: dependencies in ${manifests.join(", ")} are not read`] : [];
}

/** Domain packages of a layered repository that no concept cluster reaches into. */
function outsideClusters(map: RepoMap): RepoPackage[] {
  const reached = new Set(clustersOf(map).flatMap((cluster) => cluster.files).map((file) => packageOf(map, file)?.path));
  return map.packages
    .filter((pkg) => pkg.role !== "layer" && !isLibrary(pkg) && !pkg.adopted && !reached.has(pkg.path))
    .sort((a, b) => compare(a.path, b.path));
}

function reasonsFor(unit: Candidate, units: Candidate[], planned: ReadonlySet<string>, cycleWith: string[]): string[] {
  const consumers = units.filter((other) => other.dependsOn.includes(unit.slug)).length;
  const reasons: string[] = [];
  if (unit.kind === "repository") reasons.push("the whole repository – no tooling and nothing to cut it by");
  else if (unit.isLibrary) reasons.push(`library, ${consumers} consumer${consumers === 1 ? "" : "s"}`);
  else {
    reasons.push(`${unit.kind === "cluster" ? "concept slice" : "package"}, score ${unit.score}`);
    if (consumers) reasons.push(`${consumers} slice${consumers === 1 ? " builds" : "s build"} on it`);
  }
  if (unit.library) reasons.push(`takes ${unit.library} along, its only consumer`);
  const after = unit.dependsOn.filter((slug) => planned.has(slug));
  if (after.length) reasons.push(`after ${after.join(", ")}`);
  if (cycleWith.length) reasons.push(`in a cycle with ${cycleWith.join(", ")} – planned first`);
  return reasons;
}

export function planAdoption(input: PlanInput): AdoptionPlan {
  const { map, scopes } = input;
  const drafted = new Set(input.drafted);
  const layered = isLayered(map);
  const units = candidates(map, input.clusterEdges, drafted);

  const left: AdoptionPlan["left"] = [];
  const plannable: Candidate[] = [];
  for (const unit of [...units].sort((a, b) => compare(a.slug, b.slug))) {
    if (unit.adopted || drafted.has(unit.slug)) continue;
    const scope = scopes[unit.slug];
    if (!scope?.seeds) left.push({ slug: unit.slug, reason: "no file found for its scope – needs a person to cut the scope" });
    else if (scope.truncated) left.push({ slug: unit.slug, reason: "too large for one slice – needs a person to cut the scope" });
    else plannable.push(unit);
  }
  const tooLarge = new Set(left.map((entry) => entry.slug));

  const planned = new Set<string>();
  const slices = order(plannable).map(({ unit, cycleWith }, index): PlannedSlice => {
    const reasons = reasonsFor(unit, units, planned, cycleWith);
    const missing = unit.dependsOn.filter((slug) => tooLarge.has(slug));
    if (missing.length) reasons.push(`builds on ${missing.join(", ")}, which is left`);
    planned.add(unit.slug);
    const scope = scopes[unit.slug];
    return {
      slug: unit.slug,
      kind: unit.kind,
      target: unit.target,
      ...(unit.library ? { library: unit.library } : {}),
      dependsOn: unit.dependsOn,
      position: index + 1,
      reasons,
      ...(cycleWith.length ? { cycleWith } : {}),
      files: scope.files,
      layers: sorted(scope.layers),
      lenses: unit.kind === "repository" ? 5 : 3,
    };
  });

  if (layered) {
    const taken = new Set(units.map((unit) => unit.slug));
    for (const pkg of outsideClusters(map)) {
      const slug = sliceSlug(pkg.path, taken);
      taken.add(slug);
      left.push({ slug, reason: `package ${pkg.path} is in no concept cluster – adopt it with /adopt ${pkg.path}` });
    }
  }

  return { slices, left, layered, notes: [...unreadNote(map, slices), ...unreadManifestNote(map, slices)] };
}

// --------------------------------------------------------------------------
// The run
// --------------------------------------------------------------------------
export interface AdoptLimits {
  maxSlices: number;
  /** Unanswered questions that later slices would have to build on. */
  maxQuestions: number;
  /** Slices in a row that may fail. */
  maxFailures: number;
}

export const DEFAULT_ADOPT_LIMITS: AdoptLimits = { maxSlices: 4, maxQuestions: 60, maxFailures: 2 };

/** The lenses of Phase 2, by how many a slice gets; each analyst files `<lens>.md`. */
export const LENSES: Record<PlannedSlice["lenses"], readonly string[]> = {
  3: ["structure", "language", "architecture"],
  5: ["structure", "language", "data", "behaviour", "history"],
};

/** The lenses of a slice whose report is not among these files. */
export const missingLenses = (slice: Pick<PlannedSlice, "lenses">, files: readonly string[]): string[] =>
  LENSES[slice.lenses].filter((lens) => !files.includes(`${lens}.md`));

export interface AdoptClaim {
  slug: string;
  start: string;
  startCommit: string;
  phase: "evidence" | "draft" | "commit";
  /** Drafter passes, the first included. */
  pass: number;
  /** Of these, passes after a cut-off. */
  resumed?: number;
}

export interface AdoptSliceResult {
  outcome: "drafted" | "failed";
  at: string;
  commit?: string;
  reason?: string;
  passes: number;
  questions?: number;
  /** The branch the failed draft is kept on. */
  parked?: string;
}

export interface AdoptRunState {
  version: 1;
  run: string;
  branch: string;
  base: string;
  /** `waiting`: drafted, the answers are the user's. */
  status: "running" | "waiting" | "finished";
  phase: "draft" | "answers";
  startedAt: string;
  limits: AdoptLimits;
  consecutiveFailures: number;
  plan: AdoptionPlan | null;
  claim: AdoptClaim | null;
  slices: Record<string, AdoptSliceResult>;
  /** Why drafting ended, and the pull request once there is one. */
  stop?: { reason: string; at: string; pr: string | null };
}

const text = { type: "string", minLength: 1 };
const strings = { type: "array", items: { type: "string" } };
const whole = { type: "integer", minimum: 0 };
const closed = (required: string[], properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required, properties });

const PLANNED_SCHEMA = closed(["slug", "kind", "target", "dependsOn", "position", "reasons", "files", "layers", "lenses"], {
  slug: text,
  kind: { enum: ["package", "cluster", "repository"] },
  target: text,
  library: text,
  dependsOn: strings,
  position: whole,
  reasons: strings,
  cycleWith: strings,
  files: whole,
  layers: strings,
  lenses: { enum: [3, 5] },
});

const STATE_SCHEMA = closed(
  ["version", "run", "branch", "base", "status", "phase", "startedAt", "limits", "consecutiveFailures", "plan", "claim", "slices"],
  {
    version: { const: 1 },
    run: text,
    branch: text,
    base: text,
    status: { enum: ["running", "waiting", "finished"] },
    phase: { enum: ["draft", "answers"] },
    startedAt: text,
    limits: closed(["maxSlices", "maxQuestions", "maxFailures"], { maxSlices: whole, maxQuestions: whole, maxFailures: whole }),
    consecutiveFailures: whole,
    plan: {
      ...closed(["slices", "left", "layered", "notes"], {
        slices: { type: "array", items: PLANNED_SCHEMA },
        left: { type: "array", items: closed(["slug", "reason"], { slug: text, reason: text }) },
        layered: { type: "boolean" },
        notes: strings,
      }),
      type: ["object", "null"],
    },
    claim: {
      ...closed(["slug", "start", "startCommit", "phase", "pass"], {
        slug: text,
        start: text,
        startCommit: text,
        phase: { enum: ["evidence", "draft", "commit"] },
        pass: whole,
        resumed: whole,
      }),
      type: ["object", "null"],
    },
    slices: { type: "object" },
    stop: closed(["reason", "at", "pr"], { reason: { type: "string" }, at: text, pr: { type: ["string", "null"] } }),
  },
);

const RESULT_SCHEMA = closed(["outcome", "at", "passes"], {
  outcome: { enum: ["drafted", "failed"] },
  at: text,
  commit: text,
  reason: text,
  passes: whole,
  questions: whole,
  parked: text,
});

/** Every way `raw` is not the state of an adopt run; empty when it is one. */
export function adoptStateErrors(raw: unknown): string[] {
  const errors = schemaErrors(raw, STATE_SCHEMA);
  if (errors.length) return errors;
  const state = raw as AdoptRunState;
  const planned = new Set(state.plan?.slices.map((slice) => slice.slug) ?? []);
  for (const [slug, result] of Object.entries(state.slices)) {
    errors.push(...schemaErrors(result, RESULT_SCHEMA).map((error) => `slices/${slug}: ${error}`));
    if (!planned.has(slug)) errors.push(`slices/${slug}: not a slice of the plan`);
    if (result?.outcome === "drafted" && !result.commit) errors.push(`slices/${slug}: a drafted slice needs its commit`);
    if (result?.outcome === "failed" && !result.reason) errors.push(`slices/${slug}: a failed slice needs its reason`);
  }
  const { claim } = state;
  if (claim) {
    if (state.status !== "running" || state.phase !== "draft") errors.push("claim: only a running drafting run holds a slice");
    if (!planned.has(claim.slug)) errors.push(`claim: '${claim.slug}' is not a slice of the plan`);
    if (state.slices[claim.slug]) errors.push(`claim: '${claim.slug}' has its result already`);
  }
  if (state.status !== "running" && !state.stop) errors.push(`a ${state.status} run needs stop (reason, at, pr)`);
  return errors;
}

export function newAdoptRun(opts: { run: string; branch: string; base: string; now: string; limits?: Partial<AdoptLimits> }): AdoptRunState {
  return {
    version: 1,
    run: opts.run,
    branch: opts.branch,
    base: opts.base,
    status: "running",
    phase: "draft",
    startedAt: opts.now,
    limits: { ...DEFAULT_ADOPT_LIMITS, ...opts.limits },
    consecutiveFailures: 0,
    plan: null,
    claim: null,
    slices: {},
  };
}

// --------------------------------------------------------------------------
// What is next, and when the run stops
// --------------------------------------------------------------------------
/**
 * The first planned slice without a result whose upstream did not fail, and the slices that wait for a failed one –
 * directly or through another waiting slice.
 */
export function nextSlice(state: AdoptRunState): { slice: PlannedSlice | null; blocked: { slug: string; waitsFor: string }[] } {
  /** Slug → the failed slice it stands or waits behind. */
  const behind = new Map<string, string>();
  const blocked: { slug: string; waitsFor: string }[] = [];
  let slice: PlannedSlice | null = null;
  for (const planned of state.plan?.slices ?? []) {
    const result = state.slices[planned.slug];
    if (result) {
      if (result.outcome === "failed") behind.set(planned.slug, planned.slug);
      continue;
    }
    const waitsFor = planned.dependsOn.map((slug) => behind.get(slug)).find((slug) => slug !== undefined);
    if (waitsFor === undefined) slice ??= planned;
    else {
      behind.set(planned.slug, waitsFor);
      blocked.push({ slug: planned.slug, waitsFor });
    }
  }
  return { slice, blocked };
}

/** The questions nobody has closed: open, `talk` and answered but not applied. */
export function unanswered(store: QuestionStore, model: Parameters<typeof questionState>[1]): Question[] {
  return store.questions.filter((question) => !["applied", "withdrawn"].includes(questionState(question, model)));
}

export interface AdoptStopFacts {
  /** The slice that would start next, or null when there is none. */
  next: PlannedSlice | null;
  /** Why there is none. */
  planReason: string | null;
  openQuestions: number;
}

/** The facts of `stopReason`: the state says what is next, the store how many questions are unanswered. */
export function adoptStopFacts(state: AdoptRunState, openQuestions: number): AdoptStopFacts {
  const { slice, blocked } = nextSlice(state);
  let planReason: string | null = null;
  if (!slice) {
    if (blocked.length) planReason = `only blocked slices are left: ${blocked.map((b) => `${b.slug} waits for ${b.waitsFor}`).join(", ")}`;
    else if (!state.plan) planReason = "no plan is stored";
    else if (state.plan.slices.length) planReason = "every planned slice is drafted or failed";
    else planReason = "there is nothing to adopt";
  }
  return { next: slice, planReason, openQuestions };
}

const counted = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * Why no further slice may start, or null when the next one may. Checked in this order: the failures in a row, the
 * unanswered questions, the slice limit, nothing left to draft. A claimed slice is finished whatever this says – the
 * limits stop the run between slices.
 */
export function stopReason(state: AdoptRunState, facts: AdoptStopFacts): string | null {
  const { maxSlices, maxQuestions, maxFailures } = state.limits;
  if (state.consecutiveFailures >= maxFailures) {
    return `${counted(state.consecutiveFailures, "slice")} in a row failed (limit ${maxFailures})`;
  }
  if (facts.openQuestions >= maxQuestions) {
    const are = facts.openQuestions === 1 ? "question is" : "questions are";
    return `${facts.openQuestions} ${are} unanswered (limit ${maxQuestions}) – later slices would build on them`;
  }
  const started = Object.keys(state.slices).length;
  if (started >= maxSlices) return `the run has started ${counted(started, "slice")} (limit ${maxSlices})`;
  if (!facts.next) return facts.planReason ?? "no slice is planned";
  return null;
}

// --------------------------------------------------------------------------
// Transitions – pure: (state, facts) → next state
// --------------------------------------------------------------------------
const finished = (state: AdoptRunState): MarathonError =>
  new MarathonError(`run ${state.run} is finished (${state.stop?.reason ?? "no reason recorded"}) – start a new run`);

function drafting(state: AdoptRunState): void {
  if (state.status === "finished") throw finished(state);
  if (state.status === "waiting") throw new MarathonError(`run ${state.run} waits for the answers – /adopt answers`);
  if (state.phase !== "draft") throw new MarathonError(`run ${state.run} is applying the answers – no slice is drafted any more`);
}

function claimOf(state: AdoptRunState, slug: string): AdoptClaim {
  const { claim } = state;
  if (claim?.slug !== slug) throw new MarathonError(`${slug} is not claimed${claim ? ` (open claim: ${claim.slug})` : ""}`);
  return claim;
}

const refuseAll = (what: string, errors: string[]): void => {
  if (errors.length) throw new MarathonError(`${what}:\n  - ${errors.join("\n  - ")}`);
};

/** The whole ordered plan, once: the run changes documentation only, so it cannot go stale. */
export function applyPlan(state: AdoptRunState, plan: AdoptionPlan): AdoptRunState {
  drafting(state);
  if (state.plan) throw new MarathonError(`run ${state.run} has its plan already – a run plans once`);
  return { ...structuredClone(state), plan: structuredClone(plan) };
}

/** Takes the next slice of the plan, and no other. */
export function applyClaim(state: AdoptRunState, slug: string, startCommit: string, now: string): AdoptRunState {
  drafting(state);
  if (!state.plan) throw new MarathonError("the run has no plan yet – adopt-state.ts plan");
  if (state.claim) throw new MarathonError(`${state.claim.slug} is still claimed – a run holds one slice at a time`);
  const { slice, blocked } = nextSlice(state);
  if (slice?.slug !== slug) {
    const result = state.slices[slug];
    const waiting = blocked.find((entry) => entry.slug === slug);
    if (result) throw new MarathonError(`${slug} is ${result.outcome} already`);
    if (waiting) throw new MarathonError(`${slug} waits for ${waiting.waitsFor}, which failed`);
    throw new MarathonError(`${slug} is not the next slice of the plan – ${slice ? `that is ${slice.slug}` : "none is left"}`);
  }
  return { ...structuredClone(state), claim: { slug, start: now, startCommit, phase: "evidence", pass: 1 } };
}

/** Every lens has filed its report → the drafter may start. `lensFiles` are the file names in `evidence/`. */
export function applyEvidence(state: AdoptRunState, slug: string, lensFiles: readonly string[]): AdoptRunState {
  drafting(state);
  const claim = claimOf(state, slug);
  if (claim.phase === "commit") throw new MarathonError(`${slug} is drafted and merged into the store – only its commit is missing`);
  const missing = missingLenses(state.plan!.slices.find((slice) => slice.slug === slug)!, lensFiles);
  if (missing.length) throw new MarathonError(`${slug}: no report of the ${missing.length === 1 ? "lens" : "lenses"} ${missing.join(", ")}`);
  return { ...structuredClone(state), claim: { ...claim, phase: "draft" } };
}

/** The drafter's report is in the store; what is left is the commit. May be called again for a repeated merge. */
export function applyMergedStore(state: AdoptRunState, slug: string): AdoptRunState {
  drafting(state);
  const claim = claimOf(state, slug);
  if (claim.phase === "evidence") throw new MarathonError(`${slug}: its evidence is not recorded yet – adopt-state.ts evidence ${slug}`);
  return { ...structuredClone(state), claim: { ...claim, phase: "commit" } };
}

/** What `slice … drafted` is checked against. */
export interface DraftedFacts {
  current: string | null;
  /** Uncommitted paths that are not collected metrics. */
  dirty: string[];
  head: string | null;
  /** The claim's start commit is an ancestor of `head`. */
  aboveStart: boolean;
  /** The slice in the store as committed at `head`; null when it is not there. */
  stored: { questions: number } | null;
}

export function applyDrafted(state: AdoptRunState, slug: string, facts: DraftedFacts, now: string): AdoptRunState {
  drafting(state);
  const claim = claimOf(state, slug);
  const errors: string[] = [];
  if (claim.phase === "evidence") errors.push(`its evidence is not recorded yet – adopt-state.ts evidence ${slug}`);
  if (facts.current !== state.branch) errors.push(`the checkout is on '${facts.current ?? "?"}', not on the run branch '${state.branch}'`);
  if (facts.dirty.length) errors.push(`uncommitted changes: ${facts.dirty.slice(0, 5).join(", ")}${facts.dirty.length > 5 ? ", …" : ""}`);
  if (!facts.head || facts.head === claim.startCommit || !facts.aboveStart) {
    errors.push(`there is no new commit above ${claim.startCommit} – commit the draft as 'adopt ${slug}: draft'`);
  }
  if (!facts.stored) errors.push("the question store at HEAD does not hold the slice");
  refuseAll(`${slug} is not drafted`, errors);

  const next = structuredClone(state);
  next.claim = null;
  next.slices[slug] = { outcome: "drafted", at: now, commit: facts.head!, passes: claim.pass, questions: facts.stored!.questions };
  next.consecutiveFailures = 0;
  return next;
}

/** The branch a failed draft is kept on. */
export const parkedBranch = (branch: string, slug: string): string => `${branch}-failed-${slug}`;

/** What `slice … failed` is checked against. */
export interface FailedFacts {
  current: string | null;
  dirty: string[];
  head: string | null;
  /** The branch of the parked draft, when there is one. */
  parked: string | null;
}

/** The run branch is back at the start commit – the draft, if there was one, is parked. */
export function applyFailed(state: AdoptRunState, slug: string, reason: string, facts: FailedFacts, now: string): AdoptRunState {
  drafting(state);
  const claim = claimOf(state, slug);
  if (!reason.trim()) throw new MarathonError(`${slug} cannot fail without a reason`);
  const errors: string[] = [];
  if (facts.current !== state.branch) errors.push(`the checkout is on '${facts.current ?? "?"}', not on the run branch '${state.branch}'`);
  if (facts.dirty.length) errors.push(`uncommitted changes: ${facts.dirty.slice(0, 5).join(", ")}${facts.dirty.length > 5 ? ", …" : ""}`);
  if (facts.head !== claim.startCommit) errors.push(`'${state.branch}' is not at the slice's start commit ${claim.startCommit}`);
  const park = `git switch -c ${parkedBranch(state.branch, slug)} && git add -A && git commit -m "adopt ${slug}: failed draft" && git switch ${state.branch}`;
  if (errors.length) errors.push(`park the draft first: ${park}`);
  refuseAll(`${slug} cannot be recorded as failed yet`, errors);

  const next = structuredClone(state);
  next.claim = null;
  next.slices[slug] = {
    outcome: "failed",
    at: now,
    reason: reason.trim(),
    passes: claim.pass,
    ...(facts.parked ? { parked: facts.parked } : {}),
  };
  next.consecutiveFailures += 1;
  return next;
}

/** Gives a claim back as if it had not been taken. */
export function applyRelease(state: AdoptRunState, slug: string): AdoptRunState {
  claimOf(state, slug);
  return { ...structuredClone(state), claim: null };
}

// --------------------------------------------------------------------------
// Resume
// --------------------------------------------------------------------------
/** What the checkout says about the claimed slice when a run resumes. */
export interface OrphanFacts {
  head: string | null;
  /** Uncommitted paths that are not collected metrics. */
  dirty: string[];
  /** The report kept for this pass covers the tree as it is now. */
  reported: boolean;
  /** The file names in the slice's `evidence/`. */
  lensFiles: readonly string[];
}

/**
 * What a claim becomes when its run resumes:
 *   commit   – the store is merged: commit what is not committed, then record the slice as drafted
 *   report   – the drafter's kept report covers the tree: go on with the merge, no new pass
 *   continue – the tree holds work no report covers: a fresh drafter goes on, as a pass after a cut-off
 *   evidence – nothing is drafted but there is evidence: start the analysts whose report is missing, then the drafter
 *   release  – nothing was written: the slice goes back into the plan
 */
export type OrphanAction = "release" | "evidence" | "continue" | "report" | "commit";

export function orphanAction(claim: AdoptClaim, facts: OrphanFacts): OrphanAction {
  const written = facts.dirty.length > 0 || (!!facts.head && facts.head !== claim.startCommit);
  if (claim.phase === "commit" && written) return "commit";
  if (facts.reported) return "report";
  if (written) return "continue";
  return facts.lensFiles.length ? "evidence" : "release";
}

/** Goes on with a drafting run that was cut off. `facts` are those of the claim; null when none is open. */
export function applyResume(state: AdoptRunState, facts: OrphanFacts | null, _now: string): { state: AdoptRunState; action: OrphanAction | null } {
  drafting(state);
  const next = structuredClone(state);
  const { claim } = next;
  if (!claim) return { state: next, action: null };
  if (!facts) throw new MarathonError(`resume needs the facts of the claimed slice ${claim.slug}`);
  const action = orphanAction(claim, facts);
  if (action === "release") next.claim = null;
  else if (action === "evidence") claim.phase = "evidence";
  else if (action === "report") claim.phase = "draft";
  else if (action === "continue") {
    claim.phase = "draft";
    claim.pass += 1;
    claim.resumed = (claim.resumed ?? 0) + 1;
  }
  return { state: next, action };
}

// --------------------------------------------------------------------------
// Answers and finish
// --------------------------------------------------------------------------
/** `/adopt answers` takes the run over; a pass that was cut off is taken up again. */
export function applyAnswersStart(state: AdoptRunState, _now: string): AdoptRunState {
  if (state.status === "finished") throw finished(state);
  if (state.status === "running" && state.phase === "draft") {
    throw new MarathonError(`run ${state.run} is still drafting – go on with /adopt --marathon resume, or end it with adopt-state.ts finish`);
  }
  return { ...structuredClone(state), status: "running", phase: "answers" };
}

/**
 * Ends what is running. A drafting run waits for the answers, or is finished when it drafted nothing. A pass of the
 * answers waits again while slices are still drafted. A pull request always finishes the run, and is recorded on a
 * finished one once it is open. `openSlices`: slices of the run that are drafted and not adopted.
 */
export function applyFinish(state: AdoptRunState, opts: { reason?: string; pr?: string; openSlices: number }, now: string): AdoptRunState {
  const next = structuredClone(state);
  const reason = opts.reason ?? state.stop?.reason;
  const pr = opts.pr ?? null;
  if (state.status === "finished") {
    if (!opts.pr) throw new MarathonError(`run ${state.run} is finished already (${state.stop?.reason ?? ""}) – pass --pr <url> to record its pull request`);
    next.stop = { reason: state.stop?.reason ?? "", at: state.stop?.at ?? now, pr: opts.pr };
    return next;
  }
  if (state.claim) throw new MarathonError(`${state.claim.slug} is still claimed – record it as drafted or failed, or release it before the run ends`);
  if (state.status === "waiting") {
    if (!opts.pr) throw new MarathonError(`run ${state.run} waits for the answers already – /adopt answers, or pass --pr <url> to end it`);
    next.status = "finished";
  } else if (state.phase === "draft") {
    if (opts.pr) throw new MarathonError("a drafting run opens no pull request – the answers come first");
    if (!opts.reason) throw new MarathonError("the run has no reason to stop yet – pass --reason (e.g. the user ended it)");
    next.status = opts.openSlices > 0 ? "waiting" : "finished";
  } else {
    next.status = opts.pr || opts.openSlices === 0 ? "finished" : "waiting";
  }
  next.stop = { reason: reason ?? "", at: now, pr };
  return next;
}

// --------------------------------------------------------------------------
// The next step – what `status` prints and a resumed orchestrator reads
// --------------------------------------------------------------------------
export type NextStep =
  | { action: "plan" }
  | { action: "claim"; slug: string }
  | { action: "work"; slug: string; phase: AdoptClaim["phase"] }
  | { action: "stop"; reason: string }
  | { action: "answers" }
  | { action: "open-pr" }
  | { action: "none"; reason: string };

export function nextStep(state: AdoptRunState, facts: AdoptStopFacts): NextStep {
  if (state.status === "finished") {
    const reason = state.stop?.reason ?? "";
    if (state.stop?.pr) return { action: "none", reason: `finished (${reason}) – ${state.stop.pr}` };
    // A run that drafted nothing has nothing to put into a pull request.
    return state.phase === "answers" ? { action: "open-pr" } : { action: "none", reason: `finished (${reason})` };
  }
  if (state.status === "waiting" || state.phase === "answers") return { action: "answers" };
  if (state.claim) return { action: "work", slug: state.claim.slug, phase: state.claim.phase };
  if (!state.plan) return { action: "plan" };
  const stop = stopReason(state, facts);
  return stop ? { action: "stop", reason: stop } : { action: "claim", slug: facts.next!.slug };
}

// --------------------------------------------------------------------------
// Summary – what the user reads at the end of a run, and the body of its pull request
// --------------------------------------------------------------------------
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();
const code = (value: string): string => `\`${value}\``;

const scopeOf = (slice: PlannedSlice): string =>
  slice.kind === "repository"
    ? "the whole repository"
    : `${slice.kind === "cluster" ? "concept" : "package"} ${code(slice.target)}${slice.library ? ` + library ${code(slice.library)}` : ""}`;

/** The single-slice command that finishes a slice left as a draft. */
const adoptCommand = (slice: PlannedSlice): string =>
  slice.kind === "repository" ? "/adopt" : slice.kind === "cluster" ? `/adopt --cluster ${slice.target}` : `/adopt ${slice.target}`;

/** How many questions the summary names to be answered first. */
const FIRST_QUESTIONS = 5;

/** The run as Markdown. `store` is null while no slice is drafted. */
export function renderSummary(state: AdoptRunState, store: QuestionStore | null, model: Parameters<typeof questionState>[1] = null): string {
  const planned = state.plan?.slices ?? [];
  const drafted = planned.filter((slice) => state.slices[slice.slug]?.outcome === "drafted");
  const failed = planned.filter((slice) => state.slices[slice.slug]?.outcome === "failed");
  const waiting = new Map(nextSlice(state).blocked.map((entry) => [entry.slug, entry.waitsFor]));
  const left = [
    ...planned
      .filter((slice) => !state.slices[slice.slug])
      .map((slice) => {
        const waitsFor = waiting.get(slice.slug);
        const why = state.claim?.slug === slice.slug ? "claimed, not finished" : waitsFor ? `waits for ${code(waitsFor)}` : "not started";
        return `- ${code(slice.slug)} – ${why}`;
      }),
    ...(state.plan?.left ?? []).map((entry) => `- ${code(entry.slug)} – ${entry.reason}`),
  ];

  const out = [
    `# Adopt marathon ${state.run}`,
    "",
    `${code(state.branch)} → ${code(state.base)} · started ${state.startedAt.slice(0, 16).replace("T", " ")} UTC · ` +
      `**${drafted.length} drafted**, ${failed.length} failed, ${left.length} left`,
    "",
    `**Why drafting ended:** ${state.stop?.reason ?? "it is still running"}`,
    "",
    "## Drafted",
    "",
  ];
  const statusOf = (slug: string): string => store?.slices[slug]?.status ?? "drafted";
  if (!drafted.length) out.push("None.");
  else {
    out.push("| Slice | Scope | Status | Questions | Passes |", "|---|---|---|---:|---:|");
    for (const slice of drafted) {
      const result = state.slices[slice.slug];
      out.push(`| ${code(slice.slug)} | ${scopeOf(slice)} | ${statusOf(slice.slug)} | ${result.questions ?? 0} | ${result.passes} |`);
    }
  }
  out.push("");

  const still = drafted.filter((slice) => statusOf(slice.slug) !== "adopted");
  if (state.status === "finished" && still.length) {
    out.push("## Still drafted", "", "These stay drafts – finish each on its own:", "");
    for (const slice of still) out.push(`- ${code(slice.slug)} – ${code(adoptCommand(slice))}`);
    out.push("");
  }

  if (failed.length) {
    out.push("## Failed", "");
    for (const slice of failed) {
      const { reason, parked } = state.slices[slice.slug];
      out.push(`- ${code(slice.slug)} – ${oneLine(reason ?? "")}`);
      if (parked) out.push(`  - the draft is kept on ${code(parked)} – ${code(`git branch -D ${parked}`)} deletes it`);
    }
    out.push("");
  }

  if (left.length) out.push("## Left", "", ...left, "");
  if (state.plan?.notes.length) out.push("## Plan notes", "", ...state.plan.notes.map((note) => `- ${note}`), "");

  out.push("## Questions", "");
  if (!store?.questions.length) out.push("There are none.", "");
  else {
    const open = orderQuestions(store, unanswered(store, model).map((question) => question.id));
    const document = code(`docs/domain/adoption/questions-${state.run}.md`);
    const next = state.status === "finished" ? "" : " Run `/adopt answers` when you are done, or want to stop.";
    out.push(`${open.length} of ${counted(store.questions.length, "question")} unanswered, in ${document}.${next}`, "");
    if (open.length) {
      out.push("Answer these first:", "");
      open.slice(0, FIRST_QUESTIONS).forEach((question, i) => {
        const { impact } = impactOf(store, question.id);
        out.push(`${i + 1}. **${question.id}** (impact ${impact} · ${question.kind} · slice ${code(question.slice)}) – ${oneLine(question.question)}`);
      });
      out.push("");
    }
  }
  return out.join("\n");
}
