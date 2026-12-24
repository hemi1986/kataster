/**
 * The rehearsal of a run (`kataster staffellauf --dry-run`, T09c): which stories the run would build, in which order, where
 * it would end, what it leaves and where a builder could stop at a question – from the facts of one checkout, without a
 * model, a branch or a worktree.
 *
 * Pure: no file, no process. `rehearse` plays the run's own loop with the run's own decisions – `pickNext` picks the story (with nothing running: the rehearsal is serial),
 * `stopReason` says whether it may start – and lets each story end `done`; no limit is rebuilt here. A story that ends
 * otherwise changes what follows, so the order holds only "if each of them ends done". It is a hint, never a gate.
 */
import { type Selection, type SelectionAsk, selectStories } from "../lib/selection.ts";
import { stopReason } from "./decide.ts";
import { newStory } from "./machine.ts";
import { pickNext } from "./scheduler.ts";
import type { BacklogEntry, Limits, RehearsalProbe, StopReason, StoryRun } from "./types.ts";

export interface Rehearsal {
  /** The stories in the order the run would start them. */
  order: BacklogEntry[];
  /** Why the run would not start another one. */
  stop: { reason: StopReason; detail: string };
  /** The stories the run would not build, with the reason. */
  left: { id: string; why: string }[];
  /** The open questions of the model that the stories in `order` touch. */
  hotspots: { story: string; id: string; question: string }[];
}

export interface RehearsalOptions {
  probe: RehearsalProbe;
  /** `--stories`, or null. */
  only: string[] | null;
  limits: Limits;
  /** The branch the run would be cut from and open its pull request against; the plan names it when given. */
  base?: string;
}

/** What `--stories` or `--feature` selects in the checkout the probe describes, and whether a run may start with it. */
export function selectFrom(probe: Pick<RehearsalProbe, "entries" | "status" | "features">, ask: SelectionAsk): Selection {
  const ready = new Set(probe.entries.map((e) => e.id));
  return selectStories(
    [
      ...probe.entries.map((e) => ({ id: e.id, status: e.status, feature: e.feature, openDeps: e.openDeps })),
      ...Object.entries(probe.status).filter(([id]) => !ready.has(id)).map(([id, status]) => ({ id, status, feature: probe.features?.[id] ?? null, openDeps: [] })),
    ],
    ask,
  );
}

/** The ready stories the run may take: all, or those `--stories` names. */
export const selection = (entries: readonly BacklogEntry[], only: readonly string[] | null): BacklogEntry[] =>
  entries.filter((e) => !only || only.includes(e.id));

export function rehearse(opts: RehearsalOptions): Rehearsal {
  const { probe, only, limits } = opts;
  const order: BacklogEntry[] = [];
  const stories: Record<string, StoryRun> = {};
  let stop: Rehearsal["stop"];
  for (;;) {
    // What the rehearsal has built is done, so it is no open dependency any more.
    const entries = probe.entries.map((e) => ({ ...e, openDeps: e.openDeps.filter((id) => !stories[id]) }));
    const picked = pickNext({ entries, waiting: [], running: [], taken: new Set(Object.keys(stories)), only, parallel: 1 });
    const next = picked?.kind === "new" ? picked.entry : null;
    const reason = stopReason(
      { limits, stories, consecutiveBlocked: 0 },
      { integrationRed: null, harnessUnavailable: null, interrupted: false, usage: null, next: next ? { id: next.id, type: next.type } : null },
    );
    if (reason) {
      stop = reason;
      break;
    }
    if (!next) throw new Error("stopReason let a run go on without a next story");
    // The entry as the probe printed it: `openDeps` of the checkout, not of the rehearsal.
    order.push(probe.entries.find((e) => e.id === next.id) ?? next);
    stories[next.id] = { ...newStory(next), phase: "done" };
  }

  const left = leftOver(probe, only, order);
  const hotspots = order.flatMap((e) => (probe.hotspots[e.id] ?? []).map((h) => ({ story: e.id, id: h.id, question: h.question })));
  return { order, stop, left, hotspots };
}

/** Every ready story of the selection that is not in `order`, then every named ID that is not ready. */
function leftOver(probe: RehearsalProbe, only: string[] | null, order: BacklogEntry[]): Rehearsal["left"] {
  const built = new Set(order.map((e) => e.id));
  const wait = (dep: string): string => {
    const status = probe.status[dep];
    if (status === undefined) return `${dep} (does not exist)`;
    if (status !== "ready") return `${dep} (${status})`;
    if (probe.entries.find((e) => e.id === dep)?.human.length) return `${dep} (needs a person)`;
    return only && !only.includes(dep) ? `${dep} (not selected)` : dep;
  };
  const why = (id: string): string => {
    const status = probe.status[id];
    if (status === undefined) return "does not exist";
    if (status !== "ready") return `is ${status}, not ready`;
    const entry = probe.entries.find((e) => e.id === id);
    if (entry?.human.length) return `needs a person: ${entry.human[0]}${entry.human.length > 1 ? ` (+${entry.human.length - 1} more)` : ""}`;
    const waits = (entry?.openDeps ?? []).filter((dep) => !built.has(dep));
    return waits.length ? `waits for ${waits.map(wait).join(", ")}` : "after the stop";
  };
  const ids = [
    ...selection(probe.entries, only).map((e) => e.id),
    ...(only ?? []).filter((id) => !probe.entries.some((e) => e.id === id)),
  ];
  return [...new Set(ids)].filter((id) => !built.has(id)).map((id) => ({ id, why: why(id) }));
}

// --------------------------------------------------------------------------
// The text of `--dry-run`
// --------------------------------------------------------------------------
/** The lines `--dry-run` prints for a rehearsal; the sections without entries are left out, except the first. */
export function renderRehearsal(r: Rehearsal, opts: { probe: RehearsalProbe; only: string[] | null; limits: Limits }): string[] {
  const out = ["Order the stories would be built in, if each of them ends done:"];
  r.order.forEach((e, i) => {
    out.push(`  ${i + 1}. ${e.id}  ${e.title}  [${e.type}, lane ${e.lane}]  touches: ${e.touches.length ? e.touches.join(", ") : "(not stated)"}`);
  });
  if (!r.order.length) out.push(selection(opts.probe.entries, opts.only).length ? "  (none)" : "  (no ready story)");
  out.push(`The run would end there: ${r.stop.reason} – ${r.stop.detail}`);
  const { budgetUsd, budgetTokens } = opts.limits;
  if (budgetUsd !== null || budgetTokens !== null) {
    const set = [budgetUsd !== null ? `$${budgetUsd}` : "", budgetTokens !== null ? `${budgetTokens} tokens` : ""].filter(Boolean).join(" and ");
    out.push(`The budget (${set}) cannot be predicted: a real run may end earlier.`);
  }
  if (r.left.length) {
    out.push("Not built by this run:");
    for (const l of r.left) out.push(`  ${l.id}  ${l.why}`);
  }
  if (r.hotspots.length) {
    out.push("Open questions in the model – a builder may not decide them and could stop there:");
    for (const h of r.hotspots) out.push(`  ${h.story}  ${h.id}: ${h.question}`);
  }
  return out;
}

// --------------------------------------------------------------------------
// The Markdown plan of `--dry-run --markdown`
// --------------------------------------------------------------------------
const CHECK_BY_READING = [
  "Can each criterion hold when its story is built, or does it need a story that comes later?",
  "Does a story use something another one builds, without `depends_on`?",
  "Do two stories, or a story and an ADR, contradict each other?",
  "Is there work only a person can do? Mark its checklist item with `(human)`.",
];

/**
 * The rehearsal as a Markdown document for a person to read: every story of the order with what it promises. Pure and
 * without a date, so the same checkout gives the same text. A line or section without content is left out, except
 * *Stories in order*.
 */
export function renderPlan(r: Rehearsal, opts: RehearsalOptions): string[] {
  const { probe, limits } = opts;
  const out = ["# Run plan", "", "Rehearsal of `kataster staffellauf`. The order holds only if each story ends done.", ""];
  if (opts.base !== undefined) out.push(`Base branch: \`${opts.base}\` – the run is cut from it and its pull request targets it.`, "");
  out.push("## Stories in order", "");
  if (!r.order.length) out.push("None.", "");
  r.order.forEach((e, i) => {
    out.push(`### ${i + 1}. ${e.id} – ${e.title}`, "");
    const detail = probe.details[e.id];
    if (detail) out.push(`- File: [${detail.file}](${detail.file})`);
    out.push(`- Type: ${e.type}, lane ${e.lane}`);
    if (e.openDeps.length) out.push(`- Waits for: ${e.openDeps.join(", ")}`);
    if (e.touches.length) out.push(`- Touches: ${e.touches.join(", ")}`);
    for (const h of r.hotspots.filter((x) => x.story === e.id)) out.push(`- Open question: ${h.id} – ${h.question}`);
    if (detail?.criteria.length) {
      out.push("- Criteria:");
      for (const c of detail.criteria) out.push(`  - ${c}`);
    }
    out.push("");
  });
  out.push("## Where the run would end", "", `${r.stop.reason} – ${r.stop.detail}`);
  const { budgetUsd, budgetTokens } = limits;
  if (budgetUsd !== null || budgetTokens !== null) {
    const set = [budgetUsd !== null ? `$${budgetUsd}` : "", budgetTokens !== null ? `${budgetTokens} tokens` : ""].filter(Boolean).join(" and ");
    out.push("", `The budget (${set}) cannot be predicted: a real run may end earlier.`);
  }
  out.push("");
  if (r.left.length) {
    out.push("## Not built by this run", "");
    for (const l of r.left) out.push(`- ${l.id} – ${l.why}`);
    out.push("");
  }
  out.push("## What to check by reading", "", ...CHECK_BY_READING.map((c) => `- ${c}`));
  return out;
}
