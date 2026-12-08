/**
 * The adopt marathon: which slices of a repository are drafted, in what order, and the transitions of the run that
 * drafts them.
 *
 * A draft builds on the drafts before it, so the order is upstream first and decided here, not by a model. Pure
 * functions: the repository map, the edges between its concept clusters and the resolved scopes come in, the plan
 * comes out, and the same input in any order gives the same plan. The run is the same: the state and the facts come
 * in, the next state comes out (`adopt-state.ts` is the only writer of the file). So is what a draft may write, how it
 * goes into the question store and what an applied answer has to leave behind. Up to the last section nothing reads a file or a clock and no function
 * changes what it was given; that section reads the facts from the checkout and keeps the files of a run.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse as parseYaml } from "yaml";
import {
  changedElements, chosenOption, consistencyErrors, draftedAndReused, groupedGlossary, impactOf, markRipple, mergeReport,
  orderQuestions, questionState, rippleOf, snapshot, storeErrors,
  type DrafterReport, type Elements, type Question, type QuestionStore, type Ripple, type SliceRecord,
} from "./adopt-questions.ts";
import { adoptSkip, glossaryPaths } from "./config.ts";
import { globToRegExp } from "./glob.ts";
import * as d from "./discovery.ts";
import { GAP_REGISTER_FILE, replaceBlock } from "./gaps.ts";
import { gitRaw, isMetricsPath } from "./git.ts";
import { schemaErrors } from "./json-schema.ts";
import {
  ADOPT_LEASE_FILE, ADOPT_REPORTS_DIR, ADOPT_REVISION_FILE, ADOPT_STATE_FILE, isSuperseded, leaseOf, orchestratorError, readLease,
  takeOrchestrator,
} from "./lease.ts";
import { acquireLock, branchExists, currentBranch, MarathonError, updateLease, writeJson } from "./marathon.ts";
import { adrNumber, isOpenHotspot, parseAdr, type AdrInfo } from "./pack.ts";
import { readRepoMap, type RepoMap, type RepoPackage } from "./repo.ts";
import {
  clusterEdges as edgesBetween, importGraph, layerOf, packageForFile, resolveSlice, SLICE_FILE_LIMIT, sourceFiles,
  type ClusterEdge, type SliceSuggestion,
} from "./slices.ts";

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
  /** Set when the scope follows one import step: the files two steps would have taken. */
  narrowed?: number;
}

export interface PlanInput {
  map: RepoMap;
  clusterEdges: ClusterEdge[];
  /** Slugs drafted in an earlier run and not adopted. */
  drafted: string[];
  /** By slug. A unit without an entry has no scope. */
  scopes: Record<string, ScopeFacts>;
  /** `adopt.skip` of the profile: package paths, globs or concept names the plan leaves out. */
  skip?: string[];
}

/** A unit with what only the planner needs. */
interface Candidate extends SliceUnit {
  isLibrary: boolean;
  adopted: boolean;
  /** Why the plan leaves it out: tooling, or `adopt.skip`. Nothing waits for it. */
  setAside?: string;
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

/** `adopt.skip` names a package by path or glob, a concept by name. */
const skipped = (skip: readonly string[], target: string): boolean =>
  skip.some((entry) => entry === target || globToRegExp(entry).test(target));

function candidates(map: RepoMap, edges: ClusterEdge[], drafted: ReadonlySet<string>, ride = true, skip: readonly string[] = []): Candidate[] {
  const layered = isLayered(map);
  const packages = [...map.packages].sort((a, b) => compare(a.path, b.path));
  // A package too large for one slice brings its concepts in every repository; the stem clusters only a layered one.
  const clusters = clustersOf(map).filter((cluster) => layered || cluster.within);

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
    ...(skipped(skip, pkg.path)
      ? { setAside: "set aside in .claude/project.json (adopt.skip)" }
      : pkg.tooling ? { setAside: "tooling – its consumers list it as a dev dependency only" } : {}),
  }));

  for (const cluster of clusters) {
    const slug = clusterSlug.get(cluster.name)!;
    // A cluster has no manifest: it uses the libraries that the packages holding its files depend on.
    const hosts = cluster.files.map((file) => packageOf(map, file)).filter((pkg): pkg is RepoPackage => pkg !== undefined);
    const libraries = upstream(hosts.flatMap((pkg) => byName.get(pkg.name)?.internalDeps ?? []), slug);
    // What the package keeps besides its concepts – its shell, shared code – comes first.
    const host = cluster.within ? map.packages.find((pkg) => pkg.path === cluster.within) : undefined;
    if (host && packageSlug.has(host.name)) libraries.push(packageSlug.get(host.name)!);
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
      ...(skipped(skip, cluster.name) ? { setAside: "set aside in .claude/project.json (adopt.skip)" } : {}),
    });
  }

  // Nothing waits for what the plan leaves out on purpose.
  const aside = new Set(units.filter((unit) => unit.setAside).map((unit) => unit.slug));
  for (const unit of units) unit.dependsOn = unit.dependsOn.filter((slug) => !aside.has(slug));
  return ride ? rideAlong(units, drafted) : units;
}

/**
 * A library that exactly one open unit uses is that unit's "at most one shared library" instead of a slice of its
 * own. It never rides with another library, and a unit takes one: the best ranked.
 */
function rideAlong(units: Candidate[], drafted: ReadonlySet<string>): Candidate[] {
  const open = (unit: Candidate): boolean => !unit.adopted && !unit.setAside && !drafted.has(unit.slug);
  const bySlug = new Map(units.map((unit) => [unit.slug, unit]));
  const libraries = units
    .filter((unit) => unit.isLibrary && open(unit))
    .sort((a, b) => b.score - a.score || compare(a.slug, b.slug));

  for (const library of libraries) {
    const consumers = units.filter((unit) => bySlug.has(unit.slug) && open(unit) && unit.dependsOn.includes(library.slug));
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

/** Every unit of the repository, adopted ones included. A library drafted earlier rides along with nobody. */
export function sliceUnits(
  map: RepoMap,
  clusterEdges: ClusterEdge[],
  drafted: readonly string[] = [],
  skip: readonly string[] = [],
): { units: SliceUnit[]; layered: boolean } {
  const units = candidates(map, clusterEdges, new Set(drafted), true, skip).filter((unit) => !unit.setAside).map(({ slug, kind, target, library, dependsOn }) => ({
    slug,
    kind,
    target,
    ...(library ? { library } : {}),
    dependsOn,
  }));
  return { units, layered: isLayered(map) };
}

/**
 * The slugs of the units an earlier run drafted. Matched by what a unit is, not by its name: a slug can change when
 * the repository does. The library that rode along was drafted with its slice.
 */
export function draftedUnits(map: RepoMap, clusterEdges: ClusterEdge[], records: readonly Pick<SliceRecord, "kind" | "target" | "library">[]): string[] {
  const drafted = candidates(map, clusterEdges, new Set(), false).filter((unit) =>
    records.some((record) => (record.kind === unit.kind && record.target === unit.target) || (unit.kind === "package" && record.library === unit.target)),
  );
  return sorted(drafted.map((unit) => unit.slug));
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
  const units = candidates(map, input.clusterEdges, drafted, true, input.skip ?? []);

  const left: AdoptionPlan["left"] = [];
  const plannable: Candidate[] = [];
  for (const unit of [...units].sort((a, b) => compare(a.slug, b.slug))) {
    if (unit.adopted || drafted.has(unit.slug)) continue;
    if (unit.setAside) {
      left.push({ slug: unit.slug, reason: unit.setAside });
      continue;
    }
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
    if (scope.narrowed) reasons.push(`one import step – two reach ${scope.narrowed} files`);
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
  /** Passes of the answers so far; a revision that was set aside is tried again in the next one. */
  answerPasses?: number;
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
    answerPasses: whole,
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

/**
 * The git commands that park the files of a draft or a revision on a branch of their own, in order – the scripts commit
 * nothing themselves. Empty when there is nothing to commit and the checkout is not on that branch.
 */
export function parkSteps(opts: {
  branch: string;
  parked: string;
  current: string | null;
  /** Uncommitted paths that belong to what is parked. */
  dirty: readonly string[];
  /** The branch `parked` is there already. */
  exists: boolean;
  message: string;
  /** A file with uncommitted changes that stays with the run branch. */
  keep?: string;
}): string[] {
  const commit = [opts.keep ? `git add -A -- . ':!${opts.keep}'` : "git add -A", `git commit -m "${opts.message}"`];
  const back = `git switch ${opts.branch}`;
  if (opts.current === opts.parked) return [...(opts.dirty.length ? commit : []), back];
  return opts.dirty.length ? [`git switch ${opts.exists ? "" : "-c "}${opts.parked}`, ...commit, back] : [];
}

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
  const park = parkSteps({
    branch: state.branch, parked: parkedBranch(state.branch, slug), current: facts.current, dirty: facts.dirty,
    exists: facts.parked !== null, message: `adopt ${slug}: failed draft`,
  });
  if (errors.length && park.length) errors.push(`park the draft first: ${park.join(" && ")}`);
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
  /** The branch for the failed draft exists: the slice was being given up. */
  parked?: boolean;
}

/**
 * What a claim becomes when its run resumes:
 *   park     – the draft was being parked: finish that and record the slice as failed
 *   commit   – the store is merged: commit what is not committed, then record the slice as drafted
 *   report   – the drafter's kept report covers the tree: go on with the merge, no new pass
 *   continue – the tree holds work no report covers: a fresh drafter goes on, as a pass after a cut-off
 *   evidence – nothing is drafted but there is evidence: start the analysts whose report is missing, then the drafter
 *   release  – nothing was written: the slice goes back into the plan
 */
export type OrphanAction = "release" | "evidence" | "continue" | "report" | "commit" | "park";

export function orphanAction(claim: AdoptClaim, facts: OrphanFacts): OrphanAction {
  const written = facts.dirty.length > 0 || (!!facts.head && facts.head !== claim.startCommit);
  if (facts.parked) return "park";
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
  // A pass that was cut off is taken up, not counted again.
  const pass = state.status === "waiting" ? { answerPasses: (state.answerPasses ?? 0) + 1 } : {};
  return { ...structuredClone(state), ...pass, status: "running", phase: "answers" };
}

/**
 * Ends what is running. A drafting run waits for the answers, or is finished when it drafted nothing. A pass of the
 * answers waits again while slices are still drafted. A pull request always finishes the run, and is recorded on a
 * finished one once it is open. A waiting run nobody will answer is finished with a reason, kept next to why drafting
 * ended. `openSlices`: slices of the run that are drafted and not adopted.
 */
export function applyFinish(state: AdoptRunState, opts: { reason?: string; pr?: string; openSlices: number }, now: string): AdoptRunState {
  const next = structuredClone(state);
  let reason = opts.reason ?? state.stop?.reason;
  const pr = opts.pr ?? null;
  if (state.status === "finished") {
    if (!opts.pr) throw new MarathonError(`run ${state.run} is finished already (${state.stop?.reason ?? ""}) – pass --pr <url> to record its pull request`);
    next.stop = { reason: state.stop?.reason ?? "", at: state.stop?.at ?? now, pr: opts.pr };
    return next;
  }
  if (state.claim) throw new MarathonError(`${state.claim.slug} is still claimed – record it as drafted or failed, or release it before the run ends`);
  if (state.status === "waiting") {
    if (!opts.pr && !opts.reason) {
      throw new MarathonError(`run ${state.run} waits for the answers already – /adopt answers, or end it with --pr <url> or --reason <text>`);
    }
    if (opts.reason && state.stop?.reason) reason = `${state.stop.reason}; ended: ${opts.reason}`;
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

/** The plan as `[label, text]` lines for the scripts that show it. */
export function planLines(plan: AdoptionPlan): [string, string][] {
  return [
    ...plan.slices.map((slice): [string, string] => [
      "PLAN",
      `${slice.position}. ${slice.slug} – ${scopeOf(slice)} · ${counted(slice.files, "file")}, ${slice.lenses} lenses · ${slice.reasons.join("; ")}`,
    ]),
    ...plan.notes.map((note): [string, string] => ["PLAN", note]),
    ...plan.left.map((entry): [string, string] => ["LEFT", `${entry.slug} – ${entry.reason}`]),
  ];
}

/** The single-slice command that finishes a slice left as a draft. */
export const adoptCommand = (slice: Pick<PlannedSlice, "kind" | "target">): string =>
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

  const unrevised = Object.values(store?.slices ?? {}).filter((slice) => slice.revise);
  if (unrevised.length) {
    out.push("## Not revised", "", "These drafts do not follow every applied answer yet:", "");
    for (const { slug, revise } of unrevised) {
      out.push(`- ${code(slug)} – because of ${revise!.because.join(", ")}${revise!.skipped ? `; set aside: ${revise!.skipped.reason}` : ""}`);
    }
    out.push("");
  }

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

// --------------------------------------------------------------------------
// What a draft may write
//
// One rule for the hook that stops a write early and for the gate that nothing gets past.
// --------------------------------------------------------------------------
/** What a draft must not touch although it is documentation, and why. */
const NEVER_DRAFTED: [RegExp, string][] = [
  [/^docs\/domain\/context-map\.md$/, "the target context map is never written by an adoption"],
  [/^docs\/stories\//, "a draft writes no stories"],
  [/^docs\/domain\/adoption\//, "the reports and questions of the adoption are not the drafter's"],
  [/^docs\/domain\/gap-register\.md$/, "the gap register comes with /adopt answers"],
  [/^docs\/(?:architecture\/boundaries|engineering\/checks\.yaml$)/, "a draft adds no checks – the safety net comes with /adopt answers"],
  [/^AGENTS\.md$/, "the root AGENTS.md holds hard conventions, and those need a confirmed rule"],
];

const DRAFTED_FILES = new Set([
  "docs/domain/events.yaml",
  "docs/domain/event-storming.md",
  "docs/domain/context-map.as-is.md",
  "docs/architecture/data-model.md",
  "docs/engineering/conventions.md",
  "docs/product/vision.md",
]);

const ADR_PATH = /^docs\/adr\/(\d{4}-[^/]*\.md)$/;

// Package docs: below the root, and in no hidden directory – `.claude/CLAUDE.md` is configuration.
const PACKAGE_DOC = /^(?:[^./][^/]*\/)+(?:AGENTS|CLAUDE)\.md$/;
const SLICE_DOC = /^\.claude\/rules\/[^/]+\.md$/;
const WORK_DIR = /^\.kataster\/adopt\//;

const DRAFTED_PATTERNS = [ADR_PATH, PACKAGE_DOC, SLICE_DOC, WORK_DIR];

/** Why a draft may not write this repository-relative path; null when it may. */
export function draftPathError(path: string, glossaryPaths: readonly string[]): string | null {
  const file = posix.normalize(path);
  if (posix.isAbsolute(file) || file === ".." || file.startsWith("../")) return "outside the repository";
  const never = NEVER_DRAFTED.find(([pattern]) => pattern.test(file));
  if (never) return never[1];
  const allowed = DRAFTED_FILES.has(file)
    || glossaryPaths.some((glossary) => posix.normalize(glossary) === file)
    || DRAFTED_PATTERNS.some((pattern) => pattern.test(file));
  return allowed ? null : "a draft changes no code, tests or configuration – only its documents";
}

export const isDraftPath = (path: string, glossaryPaths: readonly string[]): boolean => draftPathError(path, glossaryPaths) === null;

/** What the hooks render after a write of `events.yaml`. */
export const RENDERED_FILES: readonly string[] = [
  "docs/domain/event-storming.md",
  "docs/domain/gap-register.md",
  "docs/stories/BACKLOG.md",
  "docs/stories/DONE.md",
];

// --------------------------------------------------------------------------
// The draft gate
// --------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>;

/** The drafter's report as it is filed. `blocked` needs only its reason. */
export interface DraftReport extends DrafterReport {
  report: "adopt-drafter";
  result: "drafted" | "blocked";
  reason?: string;
  drafted: { ids: string[]; terms: string[]; adrs: string[]; docs: string[] };
  hotspots: string[];
  builtOn: string[];
  notes?: string[];
}

const questionIds = { type: "array", items: { type: "string", pattern: "^Q-[0-9]{3,}$" } };

const REPORT_SCHEMA = closed(["report", "slice", "mode", "result"], {
  report: { const: "adopt-drafter" },
  slice: text,
  mode: { enum: ["draft", "revise"] },
  result: { enum: ["drafted", "blocked"] },
  reason: text,
  drafted: closed(["ids", "terms", "adrs", "docs"], { ids: strings, terms: strings, adrs: strings, docs: strings }),
  hotspots: strings,
  builtOn: questionIds,
  withdrawn: questionIds,
  questions: { type: "array", items: { type: "object" } },
  findings: { type: "array", items: closed(["ref", "note"], { ref: text, note: text }) },
  notes: strings,
});

/** The questions themselves are checked when they are merged into the store. */
function reportErrors(raw: unknown): string[] {
  const errors = schemaErrors(raw, REPORT_SCHEMA);
  if (!errors.length) {
    const report = raw as Partial<DraftReport>;
    const required = report.result === "blocked" ? (["reason"] as const) : (["drafted", "hotspots", "builtOn", "questions"] as const);
    errors.push(...required.filter((field) => report[field] === undefined).map((field) => `required field '${field}'`));
  }
  return errors.map((error) => `report: ${error}`);
}

export interface DraftFacts {
  /** The claimed slice, or the one being revised. */
  slug: string;
  mode: "draft" | "revise";
  /** The report as handed in. */
  report: unknown;
  startCommit: string;
  head: string | null;
  /** Every path that differs from the start commit, both sides of a rename; no collected metrics. */
  changed: string[];
  /**
   * Of these, the `RENDERED_FILES` that are the renderers' work: they hold exactly what the renderers make of the
   * drafted model – the gap register differs inside its managed block only.
   */
  rendered: string[];
  glossaryPaths: string[];
  /** The errors of `validateEvents`. */
  invalid: string[];
  /** `events.yaml` at the start commit and now. */
  before: Obj | null;
  after: Obj | null;
  /** The entries of the glossary files as they are now. */
  glossary: { term: string; text: string }[];
  /** The ADRs at the start commit and now. */
  startAdrs: AdrInfo[];
  adrs: AdrInfo[];
  /** `draftedAndReused` of the diff. */
  added: Elements;
  reused: Elements;
  /** The store as it was before this draft. */
  store: QuestionStore;
}

const itemsOf = (model: Obj | null, key: string): Map<string, Obj> =>
  new Map((Array.isArray(model?.[key]) ? (model[key] as Obj[]) : []).filter(Boolean).map((item) => [String(item.id), item]));

/** A missing status means `target`. */
const isTarget = (aggregate: Obj): boolean => (aggregate.status ?? "target") === "target";

const statusOfAdr = (adr: AdrInfo): string => adr.status.trim().toLowerCase();

/** A draft writes `as-is` or `unresolved`, and what the user decided to be the target stays as it is. */
function aggregateErrors(before: Obj | null, after: Obj): string[] {
  const was = itemsOf(before, "aggregates");
  const is = itemsOf(after, "aggregates");
  const errors: string[] = [];
  for (const [id, aggregate] of is) {
    if (isDeepStrictEqual(was.get(id), aggregate) || !isTarget(aggregate)) continue;
    const found = aggregate.status ? "is `target`" : "has no status, which means `target`";
    errors.push(`${id} ${found} – a draft never writes a target: \`as-is\` with evidence, or \`unresolved\` with an open hotspot`);
  }
  for (const [id, aggregate] of was) {
    const now = is.get(id);
    if (aggregate.status === "target" && (!now || !isTarget(now))) {
      errors.push(`${id} was \`target\`, a decision of the user – a draft does not change or remove it`);
    }
  }
  return errors;
}

/** Only a revision that withdraws the question of a hotspot may close it. */
function resolvedByDraft(facts: DraftFacts, report: DraftReport): string[] {
  const was = itemsOf(facts.before, "hotspots");
  const withdrawn = new Set(report.mode === "revise" ? report.withdrawn ?? [] : []);
  return [...itemsOf(facts.after, "hotspots")]
    .filter(([id, hotspot]) => !isOpenHotspot(hotspot) && (!was.has(id) || isOpenHotspot(was.get(id)!)))
    .filter(([id]) => !facts.store.questions.some((question) => question.anchor.hotspot === id && withdrawn.has(question.id)))
    .map(([id]) => `${id}: a draft resolves no hotspot – the answer is the user's`);
}

/** A new ADR is a proposal. A revision may reword a proposal its own slice made, nothing else that existed. */
function adrErrors(facts: DraftFacts): string[] {
  const own = new Set(facts.mode === "revise" ? facts.store.slices[facts.slug]?.drafted.adrs ?? [] : []);
  return facts.changed.flatMap((path) => {
    const file = ADR_PATH.exec(path)?.[1];
    if (!file) return [];
    const was = facts.startAdrs.find((adr) => adr.file === file);
    const is = facts.adrs.find((adr) => adr.file === file);
    if (was && !(own.has(adrNumber(file)) && statusOfAdr(was) === "proposed" && is)) {
      return [`${path}: a draft does not change or remove an existing ADR`];
    }
    if (is && statusOfAdr(is) !== "proposed") return [`${path}: an ADR of a draft is \`status: proposed\` – only the user accepts`];
    return [];
  });
}

/**
 * Everything that keeps a draft from being committed; empty when it may be. Run when the drafter hands in its report,
 * so it can repair, and again when the report is merged. A `blocked` report is only checked for its shape: its draft
 * is parked, not committed.
 */
export function draftErrors(facts: DraftFacts): string[] {
  const shape = reportErrors(facts.report);
  if (shape.length) return shape;
  const report = facts.report as DraftReport;
  if (report.slice !== facts.slug) {
    return [`the report is for slice '${report.slice}', not '${facts.slug}' – a draft is one slice of the plan`];
  }
  if (report.mode !== facts.mode) return [`the report is of a ${report.mode}, but this is a ${facts.mode}`];
  if (report.result === "blocked") return [];
  if (facts.mode === "revise" && !facts.store.slices[facts.slug]) return [`slice '${facts.slug}' has no draft to revise`];

  const errors: string[] = [];
  if (facts.head !== facts.startCommit) {
    errors.push(`HEAD is '${facts.head ?? "?"}', not the slice's start commit ${facts.startCommit} – the drafter commits nothing`);
  }
  for (const path of facts.changed) {
    if (RENDERED_FILES.includes(path) && facts.rendered.includes(path)) continue;
    const why = draftPathError(path, facts.glossaryPaths);
    if (why) errors.push(`${path}: ${why}`);
  }
  errors.push(...facts.invalid.map((error) => `events.yaml is not valid: ${error}`));
  // An unreadable model is named by the validation; it says nothing about what was removed.
  if (facts.after) errors.push(...aggregateErrors(facts.before, facts.after), ...resolvedByDraft(facts, report));
  errors.push(...adrErrors(facts));

  const previous = facts.mode === "revise" ? facts.store.slices[facts.slug]?.drafted : undefined;
  const newAdrs = newAdrsOf(facts);
  const claims: [string, string[], string[]][] = [
    ["the ID", report.drafted.ids, [...facts.added.ids, ...(previous?.ids ?? [])]],
    ["the hotspot", report.hotspots, [...facts.added.ids, ...(previous?.ids ?? [])]],
    ["the term", report.drafted.terms, [...facts.added.terms, ...(previous?.terms ?? [])]],
    ["the ADR", report.drafted.adrs, [...newAdrs, ...(previous?.adrs ?? [])]],
    ["the document", report.drafted.docs, [...facts.changed, ...(previous?.docs ?? [])]],
  ];
  for (const [what, claimed, found] of claims) {
    errors.push(...claimed.filter((name) => !found.includes(name)).map((name) => `the report claims ${what} '${name}', which the diff does not contain`));
  }

  const asked = new Set(facts.store.questions.filter((question) => question.slice === facts.slug).map((question) => question.anchor.hotspot));
  const hotspots = itemsOf(facts.after, "hotspots");

  // The questions are checked in the store they would make.
  let trial: QuestionStore;
  try {
    trial = mergeReport(facts.store, facts.slug, report, {
      kind: "package",
      target: facts.slug,
      commit: facts.startCommit,
      at: facts.startCommit,
      drafted: { ids: facts.added.ids, terms: facts.added.terms, adrs: newAdrs, docs: report.drafted.docs },
      reused: facts.reused,
      builtOn: report.builtOn,
    });
  } catch (error) {
    return [...errors, ...(error as Error).message.split("\n")];
  }
  for (const question of report.questions) {
    const id = question.anchor.hotspot;
    const hotspot = id && !asked.has(id) ? hotspots.get(id) : undefined;
    if (hotspot && !isOpenHotspot(hotspot)) errors.push(`question ${question.key}: ${id} is resolved – a question needs an open hotspot`);
  }
  errors.push(...storeErrors(trial));
  if (!facts.invalid.length) {
    // The drafter knows its questions by their key, not by the ID the trial gave them.
    const keys = new Map(trial.questions
      .filter((question) => !facts.store.questions.some((known) => known.id === question.id))
      .map((question) => [question.id, report.questions.find((entry) => entry.question === question.question)?.key]));
    // A revision may rename what a later slice still asks about: the ripple marks that slice and its turn comes.
    const slices = Object.keys(trial.slices);
    const later = new Set(facts.mode === "revise" ? slices.slice(slices.indexOf(facts.slug) + 1) : []);
    const waits = (error: string): boolean =>
      error.endsWith("does not exist") && trial.questions.some((question) => later.has(question.slice) && error.startsWith(`${question.id}:`));
    errors.push(...consistencyErrors(trial, facts.after ?? {}, facts.glossary, facts.adrs).errors
      .filter((error) => !waits(error))
      .map((error) => error.replace(/^Q-\d+/, (id) => (keys.get(id) ? `question ${keys.get(id)}` : id))));
  }
  return errors;
}

// --------------------------------------------------------------------------
// A draft becomes part of the store
// --------------------------------------------------------------------------
/** What the document says about a slice's scope, from the plan. */
export type SliceShape = Pick<SliceRecord, "kind" | "target" | "library" | "files" | "layers">;

const newAdrsOf = (facts: DraftFacts): string[] =>
  facts.adrs.filter((adr) => !facts.startAdrs.some((was) => was.file === adr.file)).map((adr) => adrNumber(adr.file));

/** What the slice drafted and reused comes from the diff; the report only adds what it built on. */
function builtOnOf(facts: DraftFacts, report: DraftReport): string[] {
  const standsOn = unanswered(facts.store, facts.after)
    .filter((question) => question.slice !== facts.slug)
    .filter((question) =>
      question.affects.ids.some((id) => facts.reused.ids.includes(id))
      || question.affects.terms.some((term) => facts.reused.terms.includes(term)))
    .map((question) => question.id);
  return [...new Set([...report.builtOn, ...standsOn])];
}

/**
 * The store with the draft in it. Only for a draft that passed `draftErrors` and is not `blocked`. A revision keeps
 * the slice's scope and marks the later slices that stand on what it changed (`changed`); `ripple` says which.
 */
export function mergeDraft(
  facts: DraftFacts,
  planned: SliceShape | null,
  opts: { changed: Elements; now: string },
): { store: QuestionStore; ripple: Ripple | null } {
  const report = facts.report as DraftReport;
  const previous = facts.mode === "revise" ? facts.store.slices[facts.slug] : undefined;
  const { kind, target, library, files, layers } = previous ?? planned!;
  const merged = mergeReport(facts.store, facts.slug, report, {
    kind,
    target,
    ...(library ? { library } : {}),
    ...(files === undefined ? {} : { files }),
    ...(layers ? { layers } : {}),
    commit: previous?.commit ?? facts.startCommit,
    at: opts.now,
    drafted: {
      ids: facts.added.ids,
      terms: facts.added.terms,
      adrs: newAdrsOf(facts),
      docs: facts.changed.filter((path) => PACKAGE_DOC.test(path) || SLICE_DOC.test(path)),
    },
    reused: facts.reused,
    builtOn: builtOnOf(facts, report),
  });
  if (!previous?.revise) return { store: merged, ripple: null };
  const source = { slice: facts.slug, because: previous.revise.because };
  return { store: markRipple(merged, source, opts.changed, opts.now), ripple: rippleOf(merged, source, opts.changed) };
}

/**
 * What the drafter's last message says about a report that passed the gate – all the orchestrator reads. The counts
 * are those of the diff; `file` is the full report.
 */
export function draftSummary(facts: DraftFacts, file: string): Record<string, unknown> {
  const report = facts.report as DraftReport;
  const head = { report: "adopt-drafter", slice: facts.slug, mode: facts.mode, result: report.result };
  if (report.result === "blocked") return { ...head, reason: report.reason, file };
  const spots = itemsOf(facts.after, "hotspots");
  const hotspots = facts.added.ids.filter((id) => spots.has(id)).length;
  return {
    ...head,
    ids: facts.added.ids.length - hotspots,
    terms: facts.added.terms.length,
    hotspots,
    questions: report.questions.length,
    findings: report.findings?.length ?? 0,
    builtOn: builtOnOf(facts, report),
    file,
  };
}

// --------------------------------------------------------------------------
// An applied answer
// --------------------------------------------------------------------------
export interface AppliedFacts {
  question: Question;
  /** `events.yaml` at `HEAD` and as the answer left it. */
  before: Obj | null;
  after: Obj | null;
  /** The glossary entries and the ADRs as the answer left them. */
  glossary: { term: string; text: string }[];
  adrs: AdrInfo[];
}

/**
 * Has applying an answer done what it says? The anchor is closed – or, for "still unclear", the hotspot is still
 * open – and an aggregate became `target` only through a boundary question and an answer that is not the draft's own
 * reading: one the question names, or one the answer created, which then has to say `target` itself.
 */
export function appliedErrors(facts: AppliedFacts): string[] {
  const { question } = facts;
  const { id, answer } = question;
  if (question.withdrawn) return [`${id}: it was withdrawn – there is nothing to apply`];
  if (!answer) return [`${id}: there is no answer to apply`];
  if (answer.form === "talk") return [`${id}: 'talk' is no answer yet – it goes to the live round`];

  const errors: string[] = [];
  const option = chosenOption(question);
  const { hotspot, term, adr } = question.anchor;
  if (hotspot) {
    const found = itemsOf(facts.after, "hotspots").get(hotspot);
    if (!found) errors.push(`${id}: ${hotspot} is gone from events.yaml – a hotspot stays, open or resolved`);
    else if (option?.keepsOpen) {
      if (!isOpenHotspot(found)) errors.push(`${id}: option ${option.key} leaves ${hotspot} open – it must not be resolved`);
    } else if (isOpenHotspot(found)) errors.push(`${id}: ${hotspot} is still open – set \`status: resolved\` and its resolution`);
  }
  if (term && facts.glossary.some((entry) => entry.term === term && entry.text.includes("[OPEN]"))) {
    errors.push(`${id}: the term '${term}' is still marked [OPEN]`);
  }
  if (adr) {
    const found = facts.adrs.find((entry) => adrNumber(entry.file) === adr);
    if (!found) errors.push(`${id}: ADR ${adr} is gone – a decision against it is \`status: rejected\``);
    else if (statusOfAdr(found) === "proposed") errors.push(`${id}: ADR ${adr} is still proposed`);
  }

  const was = itemsOf(facts.before, "aggregates");
  for (const [aggregate, now] of itemsOf(facts.after, "aggregates")) {
    const before = was.get(aggregate);
    if (!isTarget(now) || (before && isTarget(before))) continue;
    const decided = question.kind === "boundary" && !option?.keepsDraft && !option?.keepsOpen;
    // No question can name an aggregate that its answer creates; a forgotten status is not a decision.
    const meant = question.affects.ids.includes(aggregate) || (!before && now.status === "target");
    if (!decided || !meant) {
      errors.push(`${id}: ${aggregate} became \`target\` – only a boundary answer that the user chose does that, ` +
        "for an aggregate it names or one it creates with that status written out");
    }
  }
  return errors;
}

// --------------------------------------------------------------------------
// Facts – the files of a run, git, the digest and the diff of a draft, the scopes
// --------------------------------------------------------------------------
export const ADOPTION_DIR = "docs/domain/adoption/";

/** The question store of a run, or its document; repository-relative. */
export const questionsPath = (run: string, extension: "json" | "md" = "json"): string => `${ADOPTION_DIR}questions-${run}.${extension}`;

/** The git-ignored work files of a slice; repository-relative. */
export const workPath = (run: string, slug: string, ...rest: string[]): string => posix.join(".kataster/adopt", run, slug, ...rest);

/** The state as it is on disk, or null. A broken file ends the caller: nothing is planned or written from a guess. */
export function readAdoptState(path = ADOPT_STATE_FILE): AdoptRunState | null {
  if (!existsSync(path)) return null;
  let errors: string[];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
    errors = adoptStateErrors(raw);
  } catch (error) {
    errors = [`not valid JSON: ${(error as Error).message}`];
  }
  if (errors.length) {
    throw new MarathonError(
      `${d.rel(path)} is invalid:\n  - ${errors.join("\n  - ")}\n\nThe state is never overwritten while it is broken: repair it by hand ` +
        "(git and the run branch are the facts), or move it away to give the run up.",
    );
  }
  return raw as AdoptRunState;
}

/** Validates and writes the state, atomically. */
export function writeAdoptState(state: AdoptRunState, path = ADOPT_STATE_FILE): void {
  const errors = adoptStateErrors(state);
  if (errors.length) throw new Error(`refusing to write an invalid adopt state:\n  - ${errors.join("\n  - ")}`);
  writeJson(path, state);
}

/** Where a finished run's state is kept once the next run starts. */
export const adoptArchiveFile = (run: string, path = ADOPT_STATE_FILE): string => join(dirname(path), "adopt-marathon", `${run}.json`);

/** The lock of the state names the script that writes it. */
export const ADOPT_LOCK = { owner: "adopt-state.ts" };

export const updateAdoptLease = (change: Parameters<typeof updateLease>[0]): ReturnType<typeof updateLease> =>
  updateLease(change, ADOPT_LEASE_FILE, ADOPT_LOCK);

/**
 * Reads, changes and writes the state under its lock. A running run is written by its orchestrator only, and the first
 * session that writes to one without an orchestrator becomes it; a session another one replaced writes nothing. A run
 * that is not running has no orchestrator. `takeover` skips both: the caller takes the run over itself.
 */
export function updateAdoptState<T>(
  change: (state: AdoptRunState) => { state: AdoptRunState; out: T },
  opts: { caller: string | null; now: string; takeover?: boolean },
): T {
  const release = acquireLock(ADOPT_STATE_FILE, ADOPT_LOCK);
  try {
    const current = readAdoptState();
    if (!current) throw new MarathonError(`No adopt run: ${d.rel(ADOPT_STATE_FILE)} does not exist – adopt-state.ts start-run starts one.`);
    const lease = readLease(ADOPT_LEASE_FILE);
    if (!opts.takeover) {
      const refused = orchestratorError(lease, current.run, opts.caller, "adopt-state.ts resume");
      const replaced = lease?.run === current.run && isSuperseded(lease, opts.caller);
      if (refused && (current.status === "running" || replaced)) throw new MarathonError(refused);
    }
    const { state, out } = change(current);
    writeAdoptState(state);
    const { caller } = opts;
    if (caller && !opts.takeover && state.status === "running" && !leaseOf(lease, state.run).orchestrator) {
      updateAdoptLease((held) => takeOrchestrator(held, state.run, caller, opts.now));
    }
    return out;
  } finally {
    release();
  }
}

/** The drafter's report as `adopt-draft.ts report` keeps it for a resumed run. */
export interface KeptDraftReport {
  run: string;
  slug: string;
  pass: number;
  caller: string | null;
  at: string;
  startCommit: string;
  /** `treeDigest` when the report was made – later work makes the report stale. */
  digest: string;
  result: DraftReport["result"];
  report: Record<string, unknown>;
}

export const draftReportFile = (slug: string, dir = ADOPT_REPORTS_DIR): string => join(dir, `${slug}.json`);

export function keepDraftReport(report: KeptDraftReport, dir = ADOPT_REPORTS_DIR): string {
  const file = draftReportFile(report.slug, dir);
  writeJson(file, report);
  return file;
}

export function readDraftReport(slug: string, dir = ADOPT_REPORTS_DIR): KeptDraftReport | null {
  try {
    return JSON.parse(readFileSync(draftReportFile(slug, dir), "utf8")) as KeptDraftReport;
  } catch {
    return null;
  }
}

/** Is this the report of the claim's pass, and of the tree as it is? */
export const draftReportCovers = (kept: KeptDraftReport | null, run: string, claim: AdoptClaim, digest: string): boolean =>
  kept !== null && kept.run === run && kept.slug === claim.slug && kept.pass === claim.pass
  && kept.startCommit === claim.startCommit && kept.digest === digest;

export const headCommit = (): string | null => gitRaw(d.ROOT, ["rev-parse", "HEAD"])?.trim() ?? null;

/** `revision` is a new commit on top of `start`, a full hash. */
export function isAbove(start: string, revision: string): boolean {
  const commit = gitRaw(d.ROOT, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`])?.trim();
  return !!commit && commit !== start && gitRaw(d.ROOT, ["merge-base", "--is-ancestor", start, commit]) !== null;
}

/**
 * Every path that differs from the start commit – committed, staged, modified, deleted or untracked; a rename counts
 * as both its sides. Collected metrics are left out.
 */
export function changedSince(startCommit: string): string[] {
  const outputs = [
    gitRaw(d.ROOT, ["diff", "--name-only", "--no-renames", "-z", startCommit, "--"]),
    gitRaw(d.ROOT, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ];
  if (outputs.includes(null)) throw new MarathonError(`git cannot say what changed since '${startCommit}'`);
  return sorted(outputs.flatMap((out) => out!.split("\0")).filter((path) => path && !isMetricsPath(path)));
}

function contentOf(path: string): string {
  const file = join(d.ROOT, path);
  try {
    const stats = lstatSync(file);
    if (stats.isSymbolicLink()) return `link ${readlinkSync(file)}`;
    if (!stats.isFile()) return "no file";
    return `${stats.mode & 0o111 ? "x" : "-"} ${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
  } catch {
    return "deleted";
  }
}

/**
 * What a draft left in the checkout, as one hash: the same whether it is staged or not. The store and the document are
 * left out – the merge writes them, and a run cut off inside it goes on with the report.
 */
export function treeDigest(startCommit: string): string {
  const hash = createHash("sha256");
  for (const path of changedSince(startCommit).filter((p) => !p.startsWith(ADOPTION_DIR))) {
    hash.update(`${path}\0${contentOf(path)}\0`);
  }
  return hash.digest("hex");
}

/** The content of a repository-relative file as committed at `revision`; null when it is not there. */
const fileAt = (revision: string, path: string): string | null => gitRaw(d.ROOT, ["show", `${revision}:${posix.normalize(path)}`]);

/** The content of a file in the checkout; null when there is none. */
function fileNow(path: string): string | null {
  try {
    return readFileSync(join(d.ROOT, path), "utf8");
  } catch {
    return null;
  }
}

const linesOf = (text: string): string[] => text.replaceAll("\r\n", "\n").split("\n");

/** The lines `now` has and `was` does not, each as often as it is new; a line that only moved is not one. */
function newLines(was: string, now: string): string[] {
  const left = new Map<string, number>();
  for (const line of linesOf(was)) left.set(line, (left.get(line) ?? 0) + 1);
  return linesOf(now).filter((line) => {
    const n = left.get(line) ?? 0;
    if (n) left.set(line, n - 1);
    return !n;
  });
}

/** `events.yaml` as committed at `revision`; null when it is not there or cannot be read. */
export function modelAt(revision: string): Obj | null {
  try {
    const data = parseYaml(fileAt(revision, d.rel(d.EVENTS_FILE)) ?? "");
    return data && typeof data === "object" && !Array.isArray(data) ? (data as Obj) : null;
  } catch {
    return null;
  }
}

const ADR_DIR = "docs/adr/";

/** The ADRs of the checkout, or as committed at `revision`. */
export function adrsOf(revision?: string): AdrInfo[] {
  let files: string[];
  if (revision) files = (gitRaw(d.ROOT, ["ls-tree", "-z", "--name-only", revision, "--", ADR_DIR]) ?? "").split("\0").map((path) => path.slice(ADR_DIR.length));
  else files = existsSync(join(d.ROOT, ADR_DIR)) ? readdirSync(join(d.ROOT, ADR_DIR)) : [];
  return files
    .filter((file) => /^\d{4}-.*\.md$/.test(file))
    .sort(compare)
    .map((file) => parseAdr(file, (revision ? fileAt(revision, `${ADR_DIR}${file}`) : fileNow(`${ADR_DIR}${file}`)) ?? ""));
}

/**
 * The entries of every glossary file, of the checkout or as committed at `revision`. What a comment holds – the
 * example of the template – is no entry: a draft that removes it renames nothing.
 */
export function glossaryOf(revision?: string): ReturnType<typeof groupedGlossary> {
  return glossaryPaths().flatMap((path) =>
    groupedGlossary(((revision ? fileAt(revision, path) : fileNow(path)) ?? "").replace(/<!--[\s\S]*?-->/g, "")));
}

/**
 * Which of the changed `RENDERED_FILES` are the renderers' work: the backlog and the event storming hold exactly what
 * they make of the model as it is; the gap register differs from the start commit inside its managed block only –
 * the block depends on the context maps, which may have been written after it, so the merge renders it again.
 */
function renderedAmong(changed: string[], startCommit: string, model: Obj | null): string[] {
  const same = (a: string, b: string): boolean => a.replaceAll("\r\n", "\n") === b.replaceAll("\r\n", "\n");
  const outside = (text: string): string | null => replaceBlock(text.replaceAll("\r\n", "\n"), "");
  const stories = (): d.Story[] => d.loadStories().parsed;
  const expected: Record<string, () => string> = {
    "docs/domain/event-storming.md": () => d.renderEventStorming(model!),
    "docs/stories/BACKLOG.md": () => d.renderBacklog(stories(), model),
    "docs/stories/DONE.md": () => d.renderDone(stories(), model),
  };
  return RENDERED_FILES.filter((path) => {
    const now = changed.includes(path) ? fileNow(path) : null;
    if (now === null || !model) return false;
    if (path !== GAP_REGISTER_FILE) return same(now, expected[path]());
    const was = outside(fileAt(startCommit, path) ?? "");
    return was !== null && was === outside(now);
  });
}

/**
 * Everything the draft gate and the merge need to know about the checkout, against the commit the draft stands on.
 * `moved` is what the diff changed of what existed before – the ripple of a revision.
 */
export function draftFacts(opts: {
  run: string; branch: string; base: string; slug: string; mode: DraftFacts["mode"]; startCommit: string; report: unknown;
}): { facts: DraftFacts; moved: Elements } {
  const { run, branch, base, slug, mode, startCommit, report } = opts;
  // The store and the document of the run are written by the merge, from the committed store: never the draft's.
  const changed = changedSince(startCommit).filter((path) => path !== questionsPath(run) && path !== questionsPath(run, "md"));
  const eventsPath = d.rel(d.EVENTS_FILE);
  const validation = new d.Report();
  // A repository that never had a model has nothing to validate.
  if (existsSync(d.EVENTS_FILE) || fileAt(startCommit, eventsPath) !== null) d.validateEvents(validation);
  const before = modelAt(startCommit);
  const after = d.loadEventsModel();
  const glossary = glossaryOf();
  const was = snapshot(before, glossaryOf(startCommit));
  const is = snapshot(after, glossary);
  const added = changed
    .filter((path) => !RENDERED_FILES.includes(path) && !WORK_DIR.test(path))
    .flatMap((path) => newLines(fileAt(startCommit, path) ?? "", fileNow(path) ?? ""));
  const { drafted, reused } = draftedAndReused(was, is, added);
  return {
    facts: {
      slug,
      mode,
      report,
      startCommit,
      head: headCommit(),
      changed,
      rendered: validation.ok ? renderedAmong(changed, startCommit, after) : [],
      glossaryPaths: glossaryPaths(),
      invalid: validation.errors,
      before,
      after,
      glossary,
      startAdrs: adrsOf(startCommit),
      adrs: adrsOf(),
      added: drafted,
      reused,
      store: storeAt(startCommit, run) ?? { version: 1, run, branch, base, slices: {}, questions: [] },
    },
    moved: changedElements(was, is),
  };
}

/** The revision under way or last started, as `revise-next` recorded it. */
export interface Revision {
  run: string;
  slug: string;
  startCommit: string;
}

export function readRevision(run: string, file = ADOPT_REVISION_FILE): Revision | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Revision;
    return raw.run === run && typeof raw.slug === "string" && typeof raw.startCommit === "string" ? raw : null;
  } catch {
    return null;
  }
}

export const writeRevision = (revision: Revision, file = ADOPT_REVISION_FILE): void => writeJson(file, revision);
export const dropRevision = (file = ADOPT_REVISION_FILE): void => rmSync(file, { force: true });

/**
 * The commit a revision stands on. It is read from the state directory, not from `revise.json`: that file lies where
 * the drafter writes, and the gate stands on this commit.
 */
export function revisionStart(run: string, slug: string): string {
  const revision = readRevision(run);
  if (revision?.slug !== slug) {
    throw new MarathonError(`${slug}: no revision was started – \`adopt-questions.ts revise-next\` starts the next one${revision ? ` (the last: ${revision.slug})` : ""}.`);
  }
  return revision.startCommit;
}

/**
 * Fills in the commit of every applied answer that is committed by now: the first one of the run branch whose store
 * holds that record. A commit cannot name itself, so this happens on a later write.
 */
export function stampApplied(run: string, base: string, store: QuestionStore): QuestionStore {
  const missing = store.questions.filter((question) => question.applied && question.applied.commit === null);
  if (!missing.length) return store;
  const log = gitRaw(d.ROOT, ["log", "--reverse", "--format=%h", `${base}..HEAD`, "--", questionsPath(run)]) ?? "";
  const found = new Map<string, string>();
  for (const commit of log.split("\n").filter(Boolean)) {
    const then = new Map((storeAt(commit, run)?.questions ?? []).map((question) => [question.id, question.applied?.at]));
    for (const question of missing) {
      if (!found.has(question.id) && then.get(question.id) === question.applied!.at) found.set(question.id, commit);
    }
    if (found.size === missing.length) break;
  }
  if (!found.size) return store;
  return {
    ...store,
    questions: store.questions.map((question) =>
      found.has(question.id) ? { ...question, applied: { ...question.applied!, commit: found.get(question.id)! } } : question),
  };
}

/** What `repo-map.ts` has to say about a slice before it counts as adopted: one mark per package or concept. */
export function adoptionMarks(
  slice: Pick<SliceRecord, "kind" | "target" | "library">,
  map: RepoMap,
): { command: string; marked: boolean }[] {
  const script = "node .claude/skills/adopt/scripts/repo-map.ts";
  const pkg = (path: string): { command: string; marked: boolean } =>
    ({ command: `${script} --adopt ${path}`, marked: map.packages.find((entry) => entry.path === path)?.adopted === true });
  const own = slice.kind === "cluster"
    ? [{ command: `${script} --adopt-slice ${slice.target}`, marked: map.slices?.find((entry) => entry.name === slice.target)?.adopted === true }]
    : slice.kind === "package" ? [pkg(slice.target)] : map.packages.map((entry) => pkg(entry.path));
  return [...own, ...(slice.library ? [pkg(slice.library)] : [])];
}

/** The report of Phase 7 that this run wrote for a slice, repository-relative; null when there is none. */
export function sliceReport(base: string, slug: string): string | null {
  const dir = join(d.ROOT, ADOPTION_DIR);
  if (!existsSync(dir)) return null;
  const name = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${slug}\\.md$`);
  return readdirSync(dir)
    .filter((file) => name.test(file) && readFileSync(join(dir, file), "utf8").trim() !== "")
    .sort(compare)
    .map((file) => `${ADOPTION_DIR}${file}`)
    .find((path) => gitRaw(d.ROOT, ["cat-file", "-e", `${base}:${path}`]) === null) ?? null;
}

/** The lens reports of a slice; an empty file is no report. */
export function lensFilesOf(run: string, slug: string): string[] {
  const dir = join(d.ROOT, workPath(run, slug, "evidence"));
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isFile() && readFileSync(join(dir, name), "utf8").trim() !== "")
    .sort(compare);
}

function parseStore(text: string, where: string): QuestionStore {
  let raw: unknown;
  let errors: string[];
  try {
    raw = JSON.parse(text);
    errors = storeErrors(raw);
  } catch (error) {
    errors = [`not valid JSON: ${(error as Error).message}`];
  }
  if (errors.length) throw new MarathonError(`${where} is no question store:\n  - ${errors.slice(0, 10).join("\n  - ")}`);
  return raw as QuestionStore;
}

/** The store of a run as committed at `revision`; null when it is not there. */
export function storeAt(revision: string, run: string): QuestionStore | null {
  const text = gitRaw(d.ROOT, ["show", `${revision}:${questionsPath(run)}`]);
  return text === null ? null : parseStore(text, `${questionsPath(run)} at ${revision}`);
}

/** The store of a run: the file while its branch is checked out, otherwise what the branch holds. */
export function storeOfRun(state: Pick<AdoptRunState, "run" | "branch">): QuestionStore | null {
  if (currentBranch() !== state.branch) return storeAt(state.branch, state.run);
  const file = join(d.ROOT, questionsPath(state.run));
  return existsSync(file) ? parseStore(readFileSync(file, "utf8"), questionsPath(state.run)) : null;
}

/** The slices that stores in this checkout still hold as drafts. */
function draftedRecords(): SliceRecord[] {
  const dir = join(d.ROOT, ADOPTION_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^questions-.+\.json$/.test(name))
    .sort(compare)
    .flatMap((name) => Object.values(parseStore(readFileSync(join(dir, name), "utf8"), `${ADOPTION_DIR}${name}`).slices))
    .filter((record) => record.status === "drafted");
}

/**
 * Is a run name used up? By its branch, by a parked draft, by the work files or the state of an earlier run, or by a
 * question store – here or on the base – that a second run of the day would overwrite.
 */
export function runTaken(branch: string, base: string, previous: string | null): boolean {
  const run = branch.slice(branch.indexOf("/") + 1);
  return run === previous
    || branchExists(branch)
    || (gitRaw(d.ROOT, ["for-each-ref", "--format=%(refname)", `refs/heads/${parkedBranch(branch, "*")}`]) ?? "").trim() !== ""
    || existsSync(adoptArchiveFile(run))
    || existsSync(join(d.ROOT, ".kataster/adopt", run))
    || existsSync(join(d.ROOT, questionsPath(run)))
    || gitRaw(d.ROOT, ["cat-file", "-e", `${base}:${questionsPath(run)}`]) !== null;
}

/** More files than this are no slice – the cap `slice.ts` puts on a candidate set. */
const MAX_SCOPE_FILES = SLICE_FILE_LIMIT;

/** What the analysts and the drafter of a planned slice are given, as `scope.json`. */
export interface SliceScope {
  files: string[];
  byLayer: Record<string, string[]>;
  warnings: string[];
}

/**
 * The files of a concept slice: two import steps out from its seeds, or one when two take more than a slice holds. A
 * barrel file that re-exports a whole package is one step from every seed it exports, so the second step through it
 * reaches nearly every other concept – the cut would leave them all to a person.
 */
export function conceptScope(root: string, map: RepoMap, name: string): { files: string[]; seeds: number; warnings: string[]; narrowed?: number } {
  // A concept of one package is grouped across its layers already; its file names share words like `command` or
  // `dto` with the whole package, so it takes its imports and no namesakes.
  const within = map.slices?.find((slice) => slice.name === name)?.within !== undefined;
  const resolve = (depth: number) =>
    resolveSlice(root, map, { cluster: name, depth: within ? Math.min(depth, 1) : depth, maxFiles: Number.MAX_SAFE_INTEGER, ...(within ? { sameStem: false } : {}) });
  const wide = resolve(2);
  const files = (resolved: typeof wide) => resolved.files.map((entry) => entry.file);
  if (wide.files.length <= MAX_SCOPE_FILES) return { files: files(wide), seeds: wide.seeds.length, warnings: wide.warnings };
  const near = resolve(1);
  const warning = `${wide.files.length} files two import steps out – the scope follows one step; read a neighbour's neighbours when the evidence needs them`;
  return { files: files(near), seeds: near.seeds.length, warnings: [...near.warnings, warning], narrowed: wide.files.length };
}

function scopeFor(unit: SliceUnit, map: RepoMap, all: string[]): { scope: SliceScope; facts: ScopeFacts } {
  const inPackage = (path: string): string[] => all.filter((file) => packageForFile(map.packages, file)?.path === path);
  let own: string[];
  let seeds: number;
  let warnings: string[] = [];
  let narrowed: number | undefined;
  if (unit.kind === "cluster") {
    ({ files: own, seeds, warnings, narrowed } = conceptScope(d.ROOT, map, unit.target));
  } else {
    // A package that was cut into concepts keeps what none of them took.
    const taken = new Set(clustersOf(map).filter((cluster) => cluster.within === unit.target).flatMap((cluster) => cluster.files));
    own = unit.kind === "repository" ? all : inPackage(unit.target).filter((file) => !taken.has(file));
    seeds = own.length;
  }
  const files = sorted([...own, ...(unit.library ? inPackage(unit.library) : [])]);
  const byLayer: Record<string, string[]> = {};
  for (const file of files) (byLayer[layerOf(file)] ??= []).push(file);
  return {
    scope: { files, byLayer, warnings },
    facts: { files: files.length, seeds, truncated: own.length > MAX_SCOPE_FILES, layers: Object.keys(byLayer), ...(narrowed ? { narrowed } : {}) },
  };
}

/** The plan for this checkout, from its repository map, and the scope of every planned slice. */
export function planFromRepo(): { plan: AdoptionPlan; scopes: Record<string, SliceScope> } {
  const map = readRepoMap(d.ROOT);
  if (!map) throw new MarathonError("No docs/architecture/repo-map.json – run `node .claude/skills/adopt/scripts/repo-map.ts` and commit it first.");
  const all = sourceFiles(d.ROOT);
  const edges = edgesBetween((map.slices ?? []).filter((slice) => slice.files.length > 0), importGraph(d.ROOT, all).forward);
  const { skip, invalid } = adoptSkip();
  if (invalid.length) {
    throw new MarathonError(`adopt.skip in .claude/project.json holds ${invalid.map((value) => JSON.stringify(value)).join(", ")} – it is a list of package paths, globs or concept names.`);
  }
  const drafted = draftedUnits(map, edges, draftedRecords());
  const scopes: Record<string, SliceScope> = {};
  const facts: Record<string, ScopeFacts> = {};
  for (const unit of sliceUnits(map, edges, drafted, skip).units) {
    if (drafted.includes(unit.slug)) continue;
    ({ scope: scopes[unit.slug], facts: facts[unit.slug] } = scopeFor(unit, map, all));
  }
  const plan = planAdoption({ map, clusterEdges: edges, drafted, scopes: facts, skip });
  return { plan, scopes: Object.fromEntries(plan.slices.map((slice) => [slice.slug, scopes[slice.slug]])) };
}

/** Writes `scope.json` for every planned slice. */
export function writeScopes(run: string, plan: AdoptionPlan, scopes: Record<string, SliceScope>): void {
  for (const slice of plan.slices) {
    const { slug, kind, target, library, dependsOn, cycleWith, lenses } = slice;
    mkdirSync(join(d.ROOT, workPath(run, slug, "evidence")), { recursive: true });
    writeJson(join(d.ROOT, workPath(run, slug, "scope.json")), {
      slug, kind, target, library, dependsOn, cycleWith, lenses: LENSES[lenses], ...scopes[slug],
    });
  }
}
