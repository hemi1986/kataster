/**
 * Moves a story to a new status, enforcing the workflow and its preconditions:
 *   in-progress / done – all depends_on are done (for in-progress also: in progress here with nothing left to build)
 *   done (story)       – every Gherkin scenario has a test titled `ST-NNN: <scenario title>`
 *   done (all types)   – every checklist item in the acceptance criteria is ticked (`- [x]`) – also a story's foundation checklist
 *   done is final      – changes become a new story
 *   superseded         – from draft, review or ready: done elsewhere or replaced by a new planning; final as well
 *
 * Usage: node story-status.ts ST-010 in-progress|ready|done|review|superseded [--no-tracker]
 *        node story-status.ts --feature <slug> ready-for-human-review|ready [--check] [--no-tracker]
 *
 * `--feature` takes every story of one feature (`feature: <slug>`) one step on: with `ready-for-human-review` the
 * ones in `review`, with `ready` the ones in `ready-for-human-review` – the user's approval of a whole feature in
 * one call. Each story is checked like a single one; a refused story stays where it is and is named, the others
 * move (exit 1 when one was refused). The backlog is rendered once. `--check` changes nothing: it lists what would
 * move, with each story's lane – the table the user approves.
 *
 * `--no-tracker` changes the local mirror only – a marathon worker uses it, the tracker follows from its orchestrator.
 */
import * as d from "../../../lib/discovery.ts";
import * as e from "../../../lib/engineering.ts";
import { syncStatusAfterChange } from "../../../lib/backlog-sync.ts";
import { storyLane } from "../../../lib/lane.ts";

const USAGE =
  `Usage: node story-status.ts ST-NNN <${d.STATUSES.join("|")}> [--no-tracker]\n` +
  "       node story-status.ts --feature <slug> ready-for-human-review|ready [--check] [--no-tracker]";

const argv = process.argv.slice(2);
const at = argv.indexOf("--feature");
const feature = at === -1 ? null : (argv[at + 1] ?? "").replace(/^feature:/, "");
const positional = argv.filter((a, i) => !a.startsWith("--") && (at === -1 || i !== at + 1));
const unknown = argv.filter((a) => a.startsWith("--") && !["--feature", "--check", "--no-tracker"].includes(a));
const check = argv.includes("--check");

function usage(message?: string): never {
  console.error(message ? `${message}\n\n${USAGE}` : USAGE);
  process.exit(1);
}

/** Moves one story; the reason it cannot move, or null. The backlog is not rendered here. */
function move(story: d.Story, to: string, stories: Map<string, d.Story>): string[] {
  const from = String(story.meta.status);
  const errs = e.transitionErrors(story, from, to, stories);
  if (errs.length) return errs;
  e.writeStatus(story, to);
  const report = new d.Report();
  d.validateStories(report, story.path, true);
  if (!report.ok) {
    e.writeStatus(story, from);
    return [`validation failed, status left at '${from}':`, ...report.lines()];
  }
  return [];
}

if (unknown.length) usage(`Unknown option: ${unknown.join(", ")}`);
const stories = e.storiesById();

// ---- a whole feature --------------------------------------------------------
if (at !== -1) {
  const BULK: Record<string, string> = { "ready-for-human-review": "review", ready: "ready-for-human-review" };
  const to = positional[0];
  if (!feature || feature.startsWith("--")) usage("--feature needs the feature's slug.");
  if (positional.length !== 1 || !BULK[to]) usage(`--feature moves a feature one step on: ${Object.keys(BULK).join(" or ")}.`);
  const from = BULK[to];
  const all = [...stories.values()].filter((s) => d.featureOf(s.meta) === feature);
  if (!all.length) {
    console.error(`No story has 'feature: ${feature}' in docs/stories/.`);
    process.exit(1);
  }
  const due = all.filter((s) => s.meta.status === from);
  const rest = new Map<string, number>();
  for (const s of all) if (s.meta.status !== from) rest.set(String(s.meta.status), (rest.get(String(s.meta.status)) ?? 0) + 1);
  const others = [...rest].map(([status, n]) => `${n} ${status}`).join(", ");
  const line = (s: d.Story): string => `${d.storyId(s)} – ${s.meta.title} [${s.meta.type ?? "?"}, risk ${s.meta.risk ?? "–"}, ${storyLane(s.meta).lane} lane]`;

  if (!due.length) {
    console.log(`feature:${feature} – no story is '${from}'${others ? ` (${others})` : ""}: nothing to move.`);
    process.exit(0);
  }
  if (check) {
    console.log(`feature:${feature} – ${due.length} of ${all.length} stories would go from '${from}' to '${to}':`);
    for (const s of due) {
      const errs = e.transitionErrors(s, from, to, stories);
      console.log(`  ${line(s)}${errs.length ? `\n    ✗ ${errs.join("\n    ✗ ")}` : ""}`);
    }
    if (others) console.log(`Not touched: ${others}.`);
    process.exit(0);
  }

  const moved: d.Story[] = [];
  const refused: { story: d.Story; errs: string[] }[] = [];
  for (const s of due) {
    const errs = move(s, to, stories);
    if (errs.length) refused.push({ story: s, errs });
    else moved.push(s);
  }
  if (moved.length) d.writeBacklogMd();
  console.log(`feature:${feature} – ${moved.length} of ${due.length} stories: ${from} → ${to}`);
  for (const s of moved) console.log(`  ${line(s)}`);
  for (const r of refused) console.error(`  ✗ ${d.storyId(r.story)} stays '${from}':\n${r.errs.map((x) => `      - ${x}`).join("\n")}`);
  if (others) console.log(`Not touched: ${others}.`);
  // The tracker follows per story; a failure there never rolls a status back.
  for (const s of moved) {
    const tracker = syncStatusAfterChange({ ...s, meta: { ...s.meta, status: to } }, to);
    if (tracker) console.log(tracker);
  }
  process.exit(refused.length ? 1 : 0);
}

// ---- one story --------------------------------------------------------------
const [id, to] = positional;
if (check) usage("--check belongs to --feature.");
if (!id || !to || positional.length !== 2 || !(d.STATUSES as readonly string[]).includes(to)) usage();
const story = stories.get(id.toUpperCase());
if (!story) {
  console.error(`Story '${id}' not found in docs/stories/.`);
  process.exit(1);
}
const from = String(story.meta.status);
const errs = e.transitionErrors(story, from, to, stories);
if (errs.length) {
  console.error(`${d.storyId(story)} cannot go from '${from}' to '${to}':\n${errs.map((x) => `  - ${x}`).join("\n")}`);
  process.exit(1);
}
e.writeStatus(story, to);

const report = new d.Report();
d.validateStories(report, story.path, true);
if (!report.ok) {
  e.writeStatus(story, from);
  console.error(`Validation failed, status left at '${from}':\n${report.lines().join("\n")}`);
  process.exit(1);
}
d.writeBacklogMd();
console.log(`${d.storyId(story)}: ${from} → ${to}`);

// With a tracker the local mirror is only half the change. GitHub can follow from here (gh); for Jira this prints
// the MCP transition the agent has to run. A failure here never rolls the status back.
const tracker = syncStatusAfterChange({ ...story, meta: { ...story.meta, status: to } }, to);
if (tracker) console.log(tracker);
