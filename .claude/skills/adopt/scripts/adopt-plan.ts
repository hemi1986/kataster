/**
 * Shows the plan of an adopt marathon and the slice that would start next. Read-only.
 *
 * While a run has stored its plan, that plan is shown with what became of each slice; otherwise the plan is computed
 * from the repository map as `adopt-state.ts plan` would store it. The order is upstream first and decided by
 * lib/adopt-marathon.ts, not by the model.
 *
 * Usage: node .claude/skills/adopt/scripts/adopt-plan.ts [--json]
 *
 * Exit codes: 0 done · 1 refused · 2 usage · 3 nothing may start any more.
 */
import { parseArgs } from "../../../lib/args.ts";
import * as a from "../../../lib/adopt-marathon.ts";
import * as d from "../../../lib/discovery.ts";
import { MarathonError } from "../../../lib/marathon.ts";

const USAGE = `Usage: node .claude/skills/adopt/scripts/adopt-plan.ts [--json]

  --json   machine-readable plan`;

const args = parseArgs({ usage: USAGE, flags: ["--json"] });
const say = (label: string, text: string): void => console.log(`${label.padEnd(12)} ${text}`);

try {
  const state = a.readAdoptState();
  const stored = state && state.status !== "finished" && state.plan ? state : null;
  const plan = stored ? stored.plan! : a.planFromRepo().plan;

  const { slice, blocked } = stored ? a.nextSlice(stored) : { slice: plan.slices[0] ?? null, blocked: [] };
  let stop: string | null = null;
  // The limits stop a run between slices: a claimed slice is finished first.
  if (stored?.status === "running" && stored.phase === "draft" && !stored.claim) {
    const store = a.storeOfRun(stored);
    const open = store ? a.unanswered(store, d.loadEventsModel()).length : 0;
    stop = a.stopReason(stored, a.adoptStopFacts(stored, open));
  } else if (!stored && !slice) {
    stop = "there is nothing to adopt";
  }
  const waiting = stored && (stored.status === "waiting" || stored.phase === "answers");
  const next = stop || waiting || stored?.claim ? null : slice?.slug ?? null;

  if (args.flags.has("--json")) {
    console.log(JSON.stringify({ run: stored?.run ?? null, status: stored?.status ?? null, plan, claim: stored?.claim ?? null, next, blocked, stop }, null, 2));
    process.exit(stop ? 3 : 0);
  }

  say("RUN", stored ? `${stored.run} → ${stored.branch} – ${stored.status}` : "none – this is what a run started now would plan");
  for (const [label, text] of a.planLines(plan)) say(label, text);
  for (const [slug, result] of Object.entries(stored?.slices ?? {})) {
    say(result.outcome.toUpperCase(), `${slug}${result.reason ? ` – ${result.reason}` : ""}`);
  }
  if (stored?.claim) say("CLAIMED", `${stored.claim.slug} – ${stored.claim.phase}, pass ${stored.claim.pass}`);
  for (const entry of blocked) say("BLOCKED", `${entry.slug} – waits for ${entry.waitsFor}, which failed`);
  if (next) say("NEXT", next);
  if (waiting) say("NEXT", "none – the run is drafted, /adopt answers goes on");
  if (stop) say("STOP", stored ? `${stop} – end the run` : stop);
  process.exit(stop ? 3 : 0);
} catch (error) {
  if (!(error instanceof MarathonError)) throw error;
  console.error(error.message);
  process.exit(1);
}
