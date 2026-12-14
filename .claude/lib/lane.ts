/**
 * The lane of a story – how much review it gets – read from its frontmatter, never picked from a diff or a feeling.
 * `type` and `risk` are set when the story is written; `/implement`, the worker and the marathon orchestrator read the
 * same answer here.
 *
 *   fast   `chore` / `task` with `risk: low`        no review – the gate is verify.ts and the user's merge
 *   light  `chore` / `task` with any other risk,    the code reviewer alone; a domain story's scenario ↔ test
 *          `domain` with `risk: low`                traceability is check-scenarios.ts, not an acceptance tester
 *   full   everything else                          code reviewer and acceptance tester
 *
 * A missing `risk` counts as `medium`. A story the research gate covers (`risk: high`, or a gate label such as
 * `security` or `auth`) is never low, whatever its `risk` says.
 *
 * Pure apart from the default of `gated`, which reads the gate labels from the project profile.
 */
import type { Obj } from "./config.ts";
import { researchGateRequired } from "./research.ts";

export const LANES = ["fast", "light", "full"] as const;
export type Lane = (typeof LANES)[number];

/** The reviewers a lane starts, in the order they are named. */
export const LANE_REVIEWERS: Record<Lane, string[]> = {
  fast: [],
  light: ["code-reviewer"],
  full: ["code-reviewer", "acceptance-tester"],
};

const FAST_TYPES = new Set(["chore", "task"]);
const DOMAIN_TYPES = new Set(["domain", "story"]);
export const RISKS = ["low", "medium", "high"] as const;

/** The story's risk as the lane reads it: `low`, `medium` (also when missing or unknown) or `high`. */
export function storyRisk(meta: Obj): (typeof RISKS)[number] {
  const risk = typeof meta.risk === "string" ? meta.risk.toLowerCase() : "";
  return risk === "low" || risk === "high" ? risk : "medium";
}

export interface LaneInfo {
  lane: Lane;
  reviewers: string[];
  /** Why this lane, in words: `type chore, risk low`. */
  why: string;
}

export function storyLane(meta: Obj, gated: string | null = researchGateRequired(meta)): LaneInfo {
  const type = String(meta.type ?? "domain");
  const risk = storyRisk(meta);
  // A gate label outranks `risk: low`: what needs research evidence is not low risk.
  const low = risk === "low" && !gated;
  const lane: Lane = FAST_TYPES.has(type) ? (low ? "fast" : "light") : DOMAIN_TYPES.has(type) && low ? "light" : "full";
  const stated = typeof meta.risk === "string" && meta.risk ? `risk ${risk}` : "no risk set – counts as medium";
  return { lane, reviewers: LANE_REVIEWERS[lane], why: `type ${type}, ${stated}${risk === "low" && gated ? ` – not low: ${gated}` : ""}` };
}

/** One line for a script's output and the context pack. */
export function describeLane(info: LaneInfo): string {
  const reviews = info.reviewers.length ? info.reviewers.join(" and ") : "no review";
  return `${info.lane} – ${reviews} (${info.why})`;
}

export const isLane = (v: unknown): v is Lane => (LANES as readonly unknown[]).includes(v);
