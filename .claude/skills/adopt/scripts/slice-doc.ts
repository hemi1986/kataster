/**
 * Writes a path-scoped domain document for a concept slice that crosses packages or layers.
 *
 *   node .claude/skills/adopt/scripts/slice-doc.ts order \
 *     --context BC-Order \
 *     --paths "src/api/order*,src/services/order*,src/repositories/order*" \
 *     --title "Order"
 *
 * The file lands in `.claude/rules/<slug>.md` with `paths:` frontmatter. Claude Code scopes it natively;
 * OpenCode's plugin attaches it when a matching file is read or written. A real domain package still gets
 * `<package>/AGENTS.md` through package-doc.ts – this command is for the cross-cutting case, not a duplicate.
 *
 *   node .claude/skills/adopt/scripts/slice-doc.ts order --from .kataster/adopt/<run>/order/rule.md
 *
 * replaces the text of an existing document with the file's, and keeps its `paths:`. Claude Code refuses every edit
 * below `.claude/` in an unattended run (`dontAsk`), whatever the allow rules say; this script is how a drafter fills
 * the document there. It creates nothing: the paths come from the first call.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { relPath } from "../../../lib/architecture.ts";
import { ROOT } from "../../../lib/repo.ts";

const args = process.argv.slice(2);

function usage(): void {
  console.log(
    [
      "Usage: node .claude/skills/adopt/scripts/slice-doc.ts <slug> --paths <glob> [--paths <glob>] [--context BC-…] [--title <title>]",
      "       node .claude/skills/adopt/scripts/slice-doc.ts <slug> --from <file>",
      "",
      "Creates .claude/rules/<slug>.md for a concept slice that crosses packages or layers.",
      "--from replaces the text of an existing one with the file's and keeps its paths: frontmatter.",
    ].join("\n"),
  );
}

if (args.includes("--help") || args.includes("-h")) {
  usage();
  process.exit(0);
}

const slug = args.find((arg) => !arg.startsWith("--"));
const paths: string[] = [];
let context = "";
let title = "";
let from = "";
for (let i = 0; i < args.length; i += 1) {
  const take = (): string | undefined => {
    const value = args[i + 1];
    if (!value || value.startsWith("--")) return undefined;
    i += 1;
    return value;
  };
  if (args[i] === "--paths") {
    const value = take();
    if (value) paths.push(...value.split(",").map((p) => p.trim()).filter(Boolean));
  } else if (args[i] === "--context") {
    context = take() ?? context;
  } else if (args[i] === "--title") {
    title = take() ?? title;
  } else if (args[i] === "--from") {
    from = take() ?? from;
  }
}

if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
  console.error("The slug must be kebab-case (a-z, 0-9, -).");
  process.exit(1);
}
const path = join(ROOT, ".claude", "rules", `${slug}.md`);
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

if (from) {
  if (!existsSync(path)) {
    console.error(`${relPath(ROOT, path)} does not exist – create it with --paths first; --from only fills it.`);
    process.exit(1);
  }
  const source = isAbsolute(from) ? from : join(ROOT, from);
  if (!existsSync(source)) {
    console.error(`${from} does not exist.`);
    process.exit(1);
  }
  const head = FRONTMATTER.exec(readFileSync(path, "utf8"))?.[0];
  if (!head) {
    console.error(`${relPath(ROOT, path)} has no paths: frontmatter – it was not written by this script; edit it by hand.`);
    process.exit(1);
  }
  // The paths stay those of the first call: the text cannot widen where the document is loaded.
  const body = readFileSync(source, "utf8").replace(FRONTMATTER, "").replace(/^\s*\n/, "");
  writeFileSync(path, `${head}\n${body.endsWith("\n") ? body : `${body}\n`}`, "utf8");
  console.log(`Wrote the text of ${relPath(ROOT, path)} from ${from}; its paths: stay.`);
  process.exit(0);
}

if (!paths.length) {
  console.error("At least one --paths glob is required.");
  process.exit(1);
}

if (existsSync(path)) {
  console.error(`${relPath(ROOT, path)} already exists – edit it instead of overwriting.`);
  process.exit(1);
}

const heading = title || slug.replaceAll("-", " ").replace(/^\w/, (c) => c.toUpperCase());
const frontmatter = `paths:\n${paths.map((p) => `  - ${JSON.stringify(p)}`).join("\n")}`;
const contextLine = context ? ` (${context})` : "";
const content = [
  "---",
  frontmatter,
  "---",
  "",
  `# ${heading}${contextLine}`,
  "",
  `> Concept slice across layers. Recovered by \`/adopt\`; the target boundary lives in \`docs/domain/context-map.md\`.`,
  "",
  "## Purpose",
  "",
  "[OPEN] Why does this concept exist? One or two sentences, in the domain's words.",
  "",
  "## Key terms",
  "",
  "[OPEN] The terms from `CONTEXT.md` this slice owns or changes; aggregate IDs from `docs/domain/events.yaml`.",
  "",
  "## As-is boundary",
  "",
  "[OPEN] Tables, service methods, entry points and paths that hold this slice together today. Evidence, not guesses.",
  "",
  "## Boundaries",
  "",
  "- May change: [OPEN]",
  "- Must not change: [OPEN]",
  "- Cross-context communication: only through published contracts or events.",
  "",
  "## Typical pitfalls",
  "",
  "[OPEN] What breaks here? From tests, incidents and git history – not guesses.",
  "",
  "## Read next",
  "",
  "- `docs/architecture/repo-map.md`",
  "- `CONTEXT.md`",
  "- `docs/domain/events.yaml`",
  "- `docs/domain/context-map.md` and `docs/domain/context-map.as-is.md`",
  "",
].join("\n");

mkdirSync(dirname(path), { recursive: true });
writeFileSync(path, content, "utf8");
console.log(`Created ${relPath(ROOT, path)}.`);
console.log("Fill the [OPEN] sections from evidence and the user's answers – do not invent domain meaning.");
