/**
 * Import aliases: `compilerOptions.paths` and `baseUrl` of the tsconfig.json or jsconfig.json nearest to a file,
 * with the configs it extends by relative path. Not read: configs that come from a package, and `references`.
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readJsonc } from "./jsonc.ts";

interface Aliases {
  baseUrl?: string;
  paths?: Record<string, unknown>;
  /** Where the targets of `paths` start when there is no `baseUrl`. */
  pathsDir?: string;
}

function load(file: string, seen: ReadonlySet<string> = new Set()): Aliases {
  const config = seen.has(file) ? undefined : readJsonc(file);
  if (!config) return {};
  const out: Aliases = {};
  for (const parent of [config.extends].flat()) {
    if (typeof parent !== "string" || !parent.startsWith(".")) continue;
    const path = resolve(dirname(file), parent);
    Object.assign(out, load(existsSync(path) ? path : `${path}.json`, new Set([...seen, file])));
  }
  const options = config.compilerOptions;
  if (typeof options?.baseUrl === "string") out.baseUrl = resolve(dirname(file), options.baseUrl);
  if (options?.paths && typeof options.paths === "object") {
    out.paths = options.paths;
    out.pathsDir = dirname(file);
  }
  return out;
}

/** The places a specifier may point to: an exact pattern wins, then the longest prefix, then `baseUrl`. */
function targets(aliases: Aliases, specifier: string): string[] {
  let best: { weight: number; to: string[] } | undefined;
  for (const [pattern, list] of Object.entries(aliases.paths ?? {})) {
    const [prefix, suffix] = pattern.split("*");
    const matches =
      suffix === undefined
        ? specifier === pattern
        : specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix);
    const weight = suffix === undefined ? Infinity : prefix.length;
    if (!matches || !Array.isArray(list) || (best && best.weight >= weight)) continue;
    const rest = suffix === undefined ? "" : specifier.slice(prefix.length, specifier.length - suffix.length);
    best = { weight, to: list.filter((to) => typeof to === "string").map((to) => to.replace("*", () => rest)) };
  }
  if (best) return best.to.map((to) => resolve(aliases.baseUrl ?? aliases.pathsDir!, to));
  return aliases.baseUrl ? [resolve(aliases.baseUrl, specifier)] : [];
}

/** For one scan of a repository: where an import that is not relative may lead, as absolute paths. */
export function aliasResolver(root: string): (file: string, specifier: string) => string[] {
  const top = resolve(root);
  const byDir = new Map<string, Aliases>();
  const nearest = (dir: string): Aliases => {
    let found = byDir.get(dir);
    if (!found) {
      const config = ["tsconfig.json", "jsconfig.json"].map((name) => join(dir, name)).find((path) => existsSync(path));
      found = config ? load(config) : dir === top || dirname(dir) === dir ? {} : nearest(dirname(dir));
      byDir.set(dir, found);
    }
    return found;
  };
  return (file, specifier) => targets(nearest(dirname(resolve(top, file))), specifier);
}
