import { extname } from "node:path";
import { loadProfile, type Obj } from "./config.ts";
import { isTestPath } from "./glob.ts";

export interface Fn {
  path: string;
  name: string;
  line: number;
  complexity: number;
  lines: number;
  tokens: number;
}

export interface Limits {
  complexity: number;
  lines: number;
}

export interface Finding {
  path: string;
  line: number;
  name: string;
  before: { complexity: number; lines: number } | null;
  after: { complexity: number; lines: number };
  over: (keyof Limits)[];
}

export const DEFAULT_LIMITS: Limits = { complexity: 15, lines: 80 };
export const LINES_GROWTH = 5;

const SOURCE_EXT = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".go", ".rs", ".py", ".java", ".kt", ".cs", ".php", ".rb",
  ".swift", ".scala", ".dart", ".c", ".cc", ".cpp", ".h", ".hpp", ".m", ".lua",
]);
const NOT_SOURCE = new Set([
  "node_modules", "dist", "build", "out", "coverage", "vendor", "target", "docs", ".git", ".claude", ".opencode", ".kataster", "generated",
]);

export function isHealthSource(path: string): boolean {
  if (!SOURCE_EXT.has(extname(path)) || /\.d\.[cm]?ts$|\.min\.js$/.test(path) || isTestPath(path)) return false;
  return !path.split("/").slice(0, -1).some((part) => NOT_SOURCE.has(part));
}

const block = (profile: Obj): Obj =>
  profile.health !== null && typeof profile.health === "object" && !Array.isArray(profile.health) ? profile.health : {};
const validLimit = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;

export function healthLimits(profile: Obj = loadProfile()): Limits {
  const { complexity, lines } = block(profile);
  return {
    complexity: validLimit(complexity) ? complexity : DEFAULT_LIMITS.complexity,
    lines: validLimit(lines) ? lines : DEFAULT_LIMITS.lines,
  };
}

function csvRow(line: string): string[] {
  const cells: string[] = [];
  for (const m of line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)) cells.push(m[1] !== undefined ? m[1].replaceAll('""', '"') : m[2]);
  return cells;
}

export function parseLizardCsv(text: string): { functions: Fn[]; unreadable: number } {
  const functions: Fn[] = [];
  let unreadable = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("NLOC,")) continue;
    const c = csvRow(line);
    const [lines, complexity, tokens] = c.slice(0, 3).map(Number);
    const start = Number(c[9]);
    if (c.length < 11 || !c[6] || !c[7] || ![lines, complexity, tokens, start].every(Number.isInteger)) unreadable += 1;
    else functions.push({ path: c[6], name: c[7], line: start, complexity, lines, tokens });
  }
  return { functions, unreadable };
}

const ANONYMOUS = "(anonymous)";
const same = (a: Fn, b: Fn): boolean => a.complexity === b.complexity && a.lines === b.lines && a.tokens === b.tokens;

function groups(functions: Fn[], key: (f: Fn) => string): Map<string, Fn[]> {
  const out = new Map<string, Fn[]>();
  for (const f of functions) out.set(key(f), [...(out.get(key(f)) ?? []), f]);
  return out;
}

export function pairFunctions(before: Fn[], after: Fn[]): Map<Fn, Fn> {
  const pairs = new Map<Fn, Fn>();
  const used = new Set<Fn>();
  const match = (key: (f: Fn) => string, accept: (a: Fn, b: Fn) => boolean): void => {
    const old = groups(before.filter((f) => !used.has(f)), key);
    for (const f of after) {
      if (pairs.has(f)) continue;
      const found = old.get(key(f))?.find((b) => !used.has(b) && accept(f, b));
      if (!found) continue;
      pairs.set(f, found);
      used.add(found);
    }
  };
  const inFile = (f: Fn): string => `${f.path}\0${f.name}`;
  match(inFile, same);
  match(inFile, () => true);
  match((f) => f.name, same);
  match((f) => f.name, (f) => f.name !== ANONYMOUS);
  return pairs;
}

export function isOver(f: Fn, limits: Limits): boolean {
  return f.complexity > limits.complexity || f.lines > limits.lines;
}

export function healthFindings(before: Fn[], after: Fn[], limits: Limits): Finding[] {
  const pairs = pairFunctions(before, after);
  const findings: Finding[] = [];
  for (const f of after) {
    const old = pairs.get(f);
    const over: (keyof Limits)[] = [];
    if (f.complexity > limits.complexity && (!old || f.complexity > old.complexity)) over.push("complexity");
    if (f.lines > limits.lines && (!old || old.lines <= limits.lines || f.lines - old.lines >= LINES_GROWTH)) over.push("lines");
    if (!over.length) continue;
    findings.push({
      path: f.path,
      line: f.line,
      name: f.name,
      before: old ? { complexity: old.complexity, lines: old.lines } : null,
      after: { complexity: f.complexity, lines: f.lines },
      over,
    });
  }
  const excess = (x: Finding): number => Math.max(x.after.complexity / limits.complexity, x.after.lines / limits.lines);
  return findings.sort((a, b) => excess(b) - excess(a) || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
}

export function describeFinding(f: Finding): string {
  const parts = f.over.map((key) => {
    const now = f.after[key];
    if (key === "complexity") return f.before ? `complexity ${f.before.complexity} → ${now}` : `complexity ${now}`;
    return f.before ? `${f.before.lines} → ${now} lines` : `${now} lines`;
  });
  return `${f.path}:${f.line} ${f.name} – ${f.before ? "" : "new, "}${parts.join(", ")}`;
}
