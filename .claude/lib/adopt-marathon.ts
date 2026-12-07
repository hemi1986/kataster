/**
 * The adopt marathon: which slices of a repository are drafted, and in what order.
 *
 * A draft builds on the drafts before it, so the order is upstream first and decided here, not by a model. Pure
 * functions: the repository map, the edges between its concept clusters and the resolved scopes come in, the plan
 * comes out. Nothing here reads a file, and the same input in any order gives the same plan.
 */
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
