/**
 * What a change does to the functions it touches: which are over a limit now and were not, or got worse.
 *
 *   node .claude/skills/implement/scripts/code-health.ts                 # against repo.defaultBranch
 *   node .claude/skills/implement/scripts/code-health.ts --base <ref>
 *   node .claude/skills/implement/scripts/code-health.ts --json
 *
 * Exit 0 with or without findings, 1 when it cannot be measured, 2 for a wrong call. Writes nothing to the project.
 * Setup and limits: *Code health* in the README of Kataster.
 */
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { parseArgs } from "../../../lib/args.ts";
import { loadProfile, ROOT } from "../../../lib/config.ts";
import { gitRaw } from "../../../lib/git.ts";
import * as h from "../../../lib/health.ts";

const MAX_LINES = 10;
const FILES_PER_CALL = 100;
const TIMEOUT = 120_000;

const args = parseArgs({
  usage: [
    "Usage: node .claude/skills/implement/scripts/code-health.ts [--base <ref>] [--json]",
    "",
    "  --base <ref>  compare with the merge base of this ref (default: repo.defaultBranch in .claude/project.json)",
    "  --json        every finding and the counts, machine-readable",
  ].join("\n"),
  flags: ["--json"],
  values: ["--base"],
});

function fail(message: string): never {
  console.error(`code-health: ${message}`);
  process.exit(1);
}

interface Changed {
  path: string;
  before: string | null;
  after: string | null;
}

function changedFiles(base: string): Changed[] {
  const diff = gitRaw(ROOT, ["diff", "--name-status", "-M", "-z", base, "--"]);
  if (diff === null) fail(`git diff against ${base} failed`);
  const parts = diff.split("\0");
  const moves: { from: string | null; to: string | null }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i][0];
    const path = parts[i + 1];
    if (status === "R" || status === "C") moves.push({ from: path, to: parts[++i + 1] });
    else moves.push({ from: status === "A" ? null : path, to: status === "D" ? null : path });
  }
  const untracked = gitRaw(ROOT, ["ls-files", "--others", "--exclude-standard", "-z"]) ?? "";
  for (const path of untracked.split("\0").filter(Boolean)) moves.push({ from: null, to: path });

  const now = (path: string): string | null => {
    try {
      return lstatSync(join(ROOT, path)).isFile() ? readFileSync(join(ROOT, path), "utf8") : null;
    } catch {
      return null;
    }
  };
  return moves
    .map(({ from, to }) => ({
      path: (to ?? from)!,
      before: from !== null && h.isHealthSource(from) ? gitRaw(ROOT, ["show", `${base}:${from}`]) : null,
      after: to !== null && h.isHealthSource(to) ? now(to) : null,
    }))
    .filter((f) => f.before !== null || f.after !== null)
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

function measure(command: string, files: Changed[]): { before: h.Fn[]; after: h.Fn[] } {
  const dir = mkdtempSync(join(tmpdir(), "kataster-health-"));
  try {
    const origin = new Map<string, { side: "before" | "after"; path: string }>();
    for (const side of ["before", "after"] as const) {
      mkdirSync(join(dir, side));
      files.forEach((file, i) => {
        const text = file[side];
        if (text === null) return;
        const copy = join(dir, side, `${i}${extname(file.path)}`);
        writeFileSync(copy, text);
        origin.set(copy, { side, path: file.path });
      });
    }
    const out: { before: h.Fn[]; after: h.Fn[] } = { before: [], after: [] };
    const copies = [...origin.keys()];
    const quote = process.platform === "win32" ? (p: string) => `"${p}"` : (p: string) => `'${p.replaceAll("'", `'\\''`)}'`;
    for (let i = 0; i < copies.length; i += FILES_PER_CALL) {
      const list = copies.slice(i, i + FILES_PER_CALL).map(quote).join(" ");
      const call = command.includes("{files}") ? command.replaceAll("{files}", () => list) : `${command} ${list}`;
      const r = spawnSync(call, { cwd: ROOT, shell: true, encoding: "utf8", timeout: TIMEOUT, maxBuffer: 64 * 1024 * 1024 });
      const { functions, unreadable } = h.parseLizardCsv(r.stdout ?? "");
      if (r.error || r.status === null || unreadable || (r.status !== 0 && !functions.length)) {
        const why = r.error?.message ?? (unreadable ? "the output is not the CSV of lizard" : (r.stderr ?? "").trim().split("\n").pop() || `exit ${r.status}`);
        fail(`commands.functions failed – ${why}\n  ${command}`);
      }
      for (const f of functions) {
        const from = origin.get(f.path);
        if (!from) fail(`commands.functions reports a file it was not given: ${f.path}`);
        out[from.side].push({ ...f, path: from.path });
      }
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const profile = loadProfile();
const ref = args.values.get("--base") ?? String(profile.repo?.defaultBranch || "main");
const base = ref.startsWith("-") ? undefined : gitRaw(ROOT, ["merge-base", ref, "HEAD"])?.trim();
if (!base) fail(`no common commit with '${ref}' – name the base with --base <ref>`);

const files = changedFiles(base);
const command = typeof profile.commands?.functions === "string" ? profile.commands.functions.trim() : "";
const limits = h.healthLimits(profile);
const measured = command && files.length ? measure(command, files) : null;
const findings = measured ? h.healthFindings(measured.before, measured.after, limits) : [];
const lineCount = (text: string | null): number => (text ? text.split("\n").filter((l) => l.trim()).length : 0);
const sizes = files.map((f) => ({ path: f.path, before: lineCount(f.before), after: lineCount(f.after) }));
const over = (functions: h.Fn[]): number => functions.filter((f) => h.isOver(f, limits)).length;

if (args.flags.has("--json")) {
  const counts = measured ? { before: over(measured.before), after: over(measured.after) } : null;
  console.log(JSON.stringify({ base, functions: command !== "", limits, files: sizes, overLimit: counts, findings }, null, 2));
  process.exit(0);
}

const against = `${ref} (${base.slice(0, 7)})`;
const show = (lines: string[]): void => {
  for (const line of lines.slice(0, MAX_LINES)) console.log(line);
  if (lines.length > MAX_LINES) console.log(`… ${lines.length - MAX_LINES} more (--json lists all)`);
};
if (!files.length) console.log(`Code health against ${against}: no source file changed`);
else if (command) {
  console.log(`Code health against ${against}: ${findings.length ? `${findings.length} function(s) got worse` : "no function got worse"} · ${files.length} file(s)`);
  show(findings.map(h.describeFinding));
} else {
  const grown = sizes.filter((f) => f.after > f.before).sort((a, b) => b.after - b.before - (a.after - a.before) || (a.path < b.path ? -1 : 1));
  console.log(`Code health against ${against}: ${grown.length} of ${files.length} file(s) grew · functions not measured, commands.functions is not set`);
  show(grown.map((f) => `${f.path} – ${f.before ? `${f.before} → ${f.after}` : `new, ${f.after}`} lines`));
}
