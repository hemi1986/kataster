import { matchesAny } from "./glob.ts";

export interface Pair {
  rarer: string;
  other: string;
  together: number;
  changes: number;
  packages: [string, string] | null;
}

export const PAIR_WINDOW_DAYS = 365;
export const MAX_COMMIT_FILES = 30;
export const MIN_TOGETHER = 5;
export const MIN_SHARE = 0.5;

export function packageOf(path: string, packages: string[]): string | null {
  let best: string | null = null;
  for (const dir of packages) {
    if (dir !== "." && !path.startsWith(`${dir}/`)) continue;
    if (best === null || best === "." || (dir !== "." && dir.length > best.length)) best = dir;
  }
  return best;
}

export function inScope(path: string, scope: string[]): boolean {
  return matchesAny(path, scope) || scope.some((entry) => path.startsWith(`${entry.replace(/\/+$/, "")}/`));
}

export function changePairs(commits: string[][], packages: string[] = []): Pair[] {
  const changes = new Map<string, number>();
  const together = new Map<string, Map<string, number>>();
  for (const files of commits) {
    const paths = [...new Set(files)].sort();
    if (paths.length > MAX_COMMIT_FILES) continue;
    paths.forEach((path, i) => {
      changes.set(path, (changes.get(path) ?? 0) + 1);
      const partners = together.get(path) ?? new Map<string, number>();
      for (const other of paths.slice(i + 1)) partners.set(other, (partners.get(other) ?? 0) + 1);
      together.set(path, partners);
    });
  }
  const pairs: Pair[] = [];
  for (const [a, partners] of together) {
    for (const [b, count] of partners) {
      const [rarer, other] = changes.get(a)! <= changes.get(b)! ? [a, b] : [b, a];
      const total = changes.get(rarer)!;
      if (count < MIN_TOGETHER || count / total < MIN_SHARE) continue;
      const from = packageOf(rarer, packages);
      const to = packageOf(other, packages);
      pairs.push({ rarer, other, together: count, changes: total, packages: from !== null && to !== null && from !== to ? [from, to] : null });
    }
  }
  const strength = (p: Pair): number => (p.together * p.together) / p.changes;
  const key = (p: Pair): string => `${p.rarer}\0${p.other}`;
  return pairs.sort((a, b) => Number(b.packages !== null) - Number(a.packages !== null) || strength(b) - strength(a) || (key(a) < key(b) ? -1 : 1));
}

export function describePair(p: Pair): string {
  const across = p.packages ? ` · across packages: ${p.packages.join(", ")}` : "";
  return `${p.rarer} + ${p.other} – together in ${p.together} of the ${p.changes} changes of the first${across}`;
}
