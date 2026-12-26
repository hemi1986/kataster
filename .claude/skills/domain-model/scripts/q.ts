/**
 * `q` – ask the discovery files a question instead of reading them whole. Read-only: it writes nothing.
 *
 *   node .claude/skills/domain-model/scripts/q.ts <ID>                      one element (EVT, CMD, AGG, POL, RM, ACT, EXT, HS, BC, FLOW, ST)
 *   node .claude/skills/domain-model/scripts/q.ts aggregate AGG-x           aggregate, its commands/events, hotspots, data model
 *   node .claude/skills/domain-model/scripts/q.ts context BC-x              aggregates, commands, events, hotspots, context maps
 *   node .claude/skills/domain-model/scripts/q.ts hotspots [BC-x] [--all]   open hotspots (all: decided ones as one line)
 *   node .claude/skills/domain-model/scripts/q.ts term <word>               glossary entries whose term contains the word
 *   node .claude/skills/domain-model/scripts/q.ts adr list [--all]          ADRs as one line each
 *   node .claude/skills/domain-model/scripts/q.ts adr NNNN [--full]         title, status, first sentence of the decision
 *   node .claude/skills/domain-model/scripts/q.ts adr hygiene               what to tidy in docs/adr (candidates, never a gate)
 *   node .claude/skills/domain-model/scripts/q.ts gaps [BC-x]               gap register rows of a context
 *   node .claude/skills/domain-model/scripts/q.ts stories [--status s]… [--feature f] [--context BC-x] [--type t]
 *   node .claude/skills/domain-model/scripts/q.ts conventions [section]     headings, or one section
 *   node .claude/skills/domain-model/scripts/q.ts find <words>              hits in names, descriptions, rules, invariants, titles
 *   node .claude/skills/domain-model/scripts/q.ts feature <slug>            goal, limit, interactions with their building story, stories, closing story
 *   node .claude/skills/domain-model/scripts/q.ts feature-pack [--feature f] [--context BC-x]… [--find "<words>"]
 *
 * `--json` prints the data instead of Markdown. Exit 2: unknown ID or section (the three nearest are named), or bad usage.
 * The files stay the only source – every call parses them again (about 0.1 s), so there is no index to go stale.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import * as d from "../../../lib/discovery.ts";
import * as e from "../../../lib/engineering.ts";
import { parseFeature } from "../../../lib/feature-spec.ts";
import * as pack from "../../../lib/pack.ts";
import * as q from "../../../lib/query.ts";
import * as research from "../../../lib/research.ts";

const USAGE = `Usage: node .claude/skills/domain-model/scripts/q.ts <command> [--json]

  <ID>                                  one element: EVT-, CMD-, AGG-, POL-, RM-, ACT-, EXT-, HS-, BC-, FLOW-, ST-
  aggregate <AGG-x>                     aggregate with invariants, its commands and events, hotspots, data model
  context <BC-x>                        aggregates, commands, events, open hotspots, context maps of the context
  hotspots [BC-x] [--all]               open hotspots; --all adds the decided ones as one line
  term <word>                           glossary entries whose term contains the word
  adr list [--all]                      one line per ADR; --all includes superseded ones
  adr <NNNN> [--full]                   title, status, first sentence of the decision; --full the whole text
  adr hygiene                           what to tidy in docs/adr: undecided, history in the text, broken replacements, replaced, same topic
  gaps [BC-x]                           gap register rows of a context
  stories [--status s]... [--feature f] [--context BC-x] [--type t]
                                        one line per story; without a status filter all but done/superseded
  conventions [section]                 the headings, or one section of docs/engineering/conventions.md
  find <words>                          hits in names, descriptions, rules, invariants, titles, terms
  feature <slug>                        goal, out of scope, interactions with the story that builds each, all stories,
                                        the closing story, closed or open (a spec file is not needed)
  feature-pack [--feature f] [--context BC-x]... [--find "<words>"]
                                        what /feature and /shape read first, in one answer

Exit 2: unknown ID or section, or bad usage.`;

const read = (p: string): string => (existsSync(p) ? readFileSync(p, "utf8") : "");

function load(): q.QueryData {
  const model = d.loadEventsModel();
  const { parsed } = d.loadStories();
  const byId = new Map(parsed.filter((s) => typeof s.meta.id === "string").map((s) => [String(s.meta.id), s]));
  const stories: q.StoryRow[] = parsed
    .filter((s) => typeof s.meta.id === "string")
    .map((s) => ({
      id: String(s.meta.id),
      status: typeof s.meta.status === "string" ? s.meta.status : "draft",
      type: typeof s.meta.type === "string" ? s.meta.type : "domain",
      title: typeof s.meta.title === "string" ? s.meta.title : "",
      feature: d.featureOf(s.meta),
      context: typeof s.meta.context === "string" ? s.meta.context : null,
      aggregate: typeof s.meta.aggregate === "string" ? s.meta.aggregate : null,
      deps: d.dependenciesOf(s, byId),
      file: d.rel(s.path),
    }));
  const adrDir = join(d.ROOT, "docs", "adr");
  const adrs: q.AdrDoc[] = existsSync(adrDir)
    ? readdirSync(adrDir)
        .filter((f) => /^\d{4}-.*\.md$/.test(f))
        .sort()
        .map((f) => pack.parseAdr(f, read(join(adrDir, f))))
    : [];
  const glossary = e.glossaryFiles().flatMap((file) => pack.glossaryEntries(read(file)));
  const researchRows: q.ResearchRow[] = research.researchFiles().map((file) => {
    const state = research.researchStatus(file);
    return { file: state.relPath, topic: state.topic, question: state.question, retrieved: state.retrieved, expires: state.expires };
  });
  const features: q.FeatureFile[] = d.featureFiles().map((file) => {
    const slug = basename(file, ".md");
    return { slug, ...parseFeature(slug, read(file)) };
  });
  return {
    model,
    stories,
    features,
    adrs,
    glossary,
    targetMap: read(join(d.ROOT, "docs", "domain", "context-map.md")),
    asIsMap: read(join(d.ROOT, "docs", "domain", "context-map.as-is.md")),
    gapRegister: read(join(d.ROOT, "docs", "domain", "gap-register.md")),
    dataModel: read(join(d.ROOT, "docs", "architecture", "data-model.md")),
    conventions: read(join(d.ROOT, "docs", "engineering", "conventions.md")),
    research: researchRows,
  };
}

interface Parsed {
  positional: string[];
  flags: Set<string>;
  values: Map<string, string[]>;
}

const FLAGS = new Set(["--json", "--all", "--full"]);
const VALUES = new Set(["--status", "--feature", "--context", "--type", "--find"]);

function parse(argv: string[]): Parsed {
  const out: Parsed = { positional: [], flags: new Set(), values: new Map() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (FLAGS.has(name)) {
      out.flags.add(name);
    } else if (VALUES.has(name)) {
      const value = eq === -1 ? argv[(i += 1)] : arg.slice(eq + 1);
      if (value === undefined || value.startsWith("--")) usage(`${name} needs a value.`);
      out.values.set(name, [...(out.values.get(name) ?? []), value]);
    } else if (arg.startsWith("--")) {
      usage(`Unknown option '${arg}'.`);
    } else {
      out.positional.push(arg);
    }
  }
  return out;
}

function usage(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

function run(args: Parsed, data: q.QueryData): q.Answer {
  const [command, ...rest] = args.positional;
  const one = (name: string): string | null => args.values.get(name)?.at(-1) ?? null;
  const need = (what: string): string => rest[0] ?? usage(`\`q ${command}\` needs ${what}.`);
  switch (command) {
    case undefined:
      return usage("No command.");
    case "aggregate":
      return q.aggregate(data, need("an aggregate ID"));
    case "context":
      return q.context(data, need("a context ID"));
    case "hotspots":
      return q.hotspots(data, rest[0] ?? null, args.flags.has("--all"));
    case "term":
      return q.term(data, need("a word"));
    case "adr":
      if (rest[0] === "list") return q.adrList(data, args.flags.has("--all"));
      if (rest[0] === "hygiene") return q.adrHygiene(data);
      return q.adr(data, need("`list`, `hygiene` or an ADR number"), args.flags.has("--full"));
    case "gaps":
      return q.gaps(data, rest[0] ?? null);
    case "stories":
      return q.stories(data, {
        statuses: args.values.get("--status") ?? [],
        feature: one("--feature"),
        context: one("--context"),
        type: one("--type"),
      });
    case "conventions":
      return q.conventions(data, rest.join(" ") || null);
    case "find":
      return q.find(data, need("words").concat(" ", rest.slice(1).join(" ")));
    case "feature":
      return q.feature(data, need("a feature slug"));
    case "feature-pack":
      return q.featurePack(data, { feature: one("--feature"), contexts: args.values.get("--context") ?? [], find: one("--find") });
    default:
      return q.element(data, command);
  }
}

const args = parse(process.argv.slice(2));
try {
  const answer = run(args, load());
  console.log(args.flags.has("--json") ? JSON.stringify(answer.data, null, 2) : answer.text);
} catch (err) {
  if (err instanceof q.QueryError) {
    console.error(err.message);
    process.exit(2);
  }
  throw err;
}
