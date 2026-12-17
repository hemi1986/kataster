/**
 * The `orchestrator` block of `.claude/project.json` (plan 4.8, E15): defaults, checks, and the result as one typed
 * object. `project.json` names only what differs; an unknown key or a value of the wrong type is an error with its
 * path (`orchestrator.limits.maxFixRounds: …`), never a silent default.
 *
 * Pure: the profile is passed in, nothing is read. CLI flags are applied by the caller on top of the result.
 */
import type { ModelChoice } from "./harness/types.ts";
import type { HarnessName, Limits, StepName } from "./types.ts";

export interface StepConfig { opencode: ModelChoice | null; claude: ModelChoice | null }
export interface OrchestratorConfig {
  harness: HarnessName;
  maxParallel: number;
  limits: Limits;
  steps: Record<StepName, StepConfig>;
  claude: { permissionMode: "dontAsk" | "acceptEdits" };
  worktree: { root: string | null; setup: string[] | null; copy: string[] };
  gates: { exclusive: boolean; e2e: boolean };
  finish: { push: boolean; pullRequest: boolean };
}

export const MAX_PARALLEL = 4;

/** The block as the plan lists it; a profile without the block gets exactly this. */
export const DEFAULT_ORCHESTRATOR_CONFIG: OrchestratorConfig = {
  harness: "opencode",
  maxParallel: 1,
  limits: {
    maxStories: 6, maxFixRounds: 3, maxFailures: 3, gateFoundation: true,
    budgetUsd: null, budgetTokens: null,
    stepTimeoutMinutes: 60, gateTimeoutMinutes: 20, rateLimitWaitMinutes: 60,
    usageLimitWaitMinutes: 330,
  },
  steps: {
    implement: { opencode: null, claude: null },
    "code-reviewer": { opencode: null, claude: null },
    "acceptance-tester": { opencode: null, claude: null },
  },
  claude: { permissionMode: "dontAsk" },
  worktree: { root: null, setup: null, copy: [] },
  gates: { exclusive: true, e2e: false },
  finish: { push: true, pullRequest: true },
};

// --------------------------------------------------------------------------
// Checks
// --------------------------------------------------------------------------
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const show = (v: unknown): string => (v === undefined ? "missing" : JSON.stringify(v));

type Kind = "count0" | "count1" | "bool" | "amount|null" | "minutes" | "minutes0";
/** Every field of `Limits` and what it takes. */
const LIMIT_FIELDS: Record<keyof Limits, Kind> = {
  maxStories: "count1",
  maxFixRounds: "count0",
  maxFailures: "count1",
  gateFoundation: "bool",
  budgetUsd: "amount|null",
  budgetTokens: "amount|null",
  stepTimeoutMinutes: "minutes",
  gateTimeoutMinutes: "minutes",
  rateLimitWaitMinutes: "minutes",
  usageLimitWaitMinutes: "minutes0",
};

/** Why `v` does not fit `kind`, or null. */
function kindProblem(kind: Kind, v: unknown): string | null {
  switch (kind) {
    case "count0":
      return Number.isInteger(v) && (v as number) >= 0 ? null : `must be a whole number ≥ 0, is ${show(v)}`;
    case "count1":
      return Number.isInteger(v) && (v as number) >= 1 ? null : `must be a whole number ≥ 1, is ${show(v)}`;
    case "bool":
      return typeof v === "boolean" ? null : `must be true or false, is ${show(v)}`;
    case "amount|null":
      return v === null || (typeof v === "number" && Number.isFinite(v) && v > 0) ? null : `must be a number > 0 or null, is ${show(v)}`;
    case "minutes":
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? null : `must be a number > 0, is ${show(v)}`;
    case "minutes0":
      return typeof v === "number" && Number.isFinite(v) && v >= 0 ? null : `must be a number ≥ 0, is ${show(v)}`;
  }
}

/**
 * The problems of a complete `Limits` object (every field present, none unknown) – for a state that is read back, as
 * opposed to the block of the profile, where every field is optional.
 */
export function limitsErrors(raw: unknown, path: string): string[] {
  if (!isObj(raw)) return [`${path}: must be an object, is ${show(raw)}`];
  const errors: string[] = [];
  for (const key of Object.keys(raw)) if (!(key in LIMIT_FIELDS)) errors.push(`${path}.${key}: unknown key`);
  for (const [key, kind] of Object.entries(LIMIT_FIELDS) as [keyof Limits, Kind][]) {
    const problem = kindProblem(kind, raw[key]);
    if (problem) errors.push(`${path}.${key}: ${problem}`);
  }
  return errors;
}

const STEP_NAMES: readonly StepName[] = ["implement", "code-reviewer", "acceptance-tester"];
const HARNESSES: readonly HarnessName[] = ["opencode", "claude"];
const PERMISSION_MODES = ["dontAsk", "acceptEdits"] as const;

/** Reads one section: reports unknown keys, and hands each present key to its reader. */
function section(raw: unknown, path: string, errors: string[], readers: Record<string, (v: unknown, at: string) => void>): void {
  if (raw === undefined) return;
  if (!isObj(raw)) {
    errors.push(`${path}: must be an object, is ${show(raw)}`);
    return;
  }
  for (const [key, value] of Object.entries(raw)) {
    const read = readers[key];
    if (!read) errors.push(`${path}.${key}: unknown key (known: ${Object.keys(readers).join(", ")})`);
    else read(value, `${path}.${key}`);
  }
}

/** Takes `v` into `set` when it passes `kind`; otherwise records the problem and leaves the default. */
function take(errors: string[], kind: Kind, set: (v: never) => void): (v: unknown, at: string) => void {
  return (v, at) => {
    const problem = kindProblem(kind, v);
    if (problem) errors.push(`${at}: ${problem}`);
    else set(v as never);
  };
}

const stringList = (errors: string[], set: (v: string[]) => void, nullable: boolean) => (v: unknown, at: string): void => {
  if (v === null && nullable) return set(null as never);
  if (Array.isArray(v) && v.every((s) => typeof s === "string" && s.trim() !== "")) return set([...(v as string[])]);
  errors.push(`${at}: must be a list of non-empty strings${nullable ? " or null" : ""}, is ${show(v)}`);
};

function modelChoice(v: unknown, at: string, harness: HarnessName, errors: string[]): ModelChoice | null | undefined {
  if (v === null) return null;
  if (!isObj(v)) {
    errors.push(`${at}: must be an object { model, effort } or null, is ${show(v)}`);
    return undefined;
  }
  const before = errors.length;
  for (const key of Object.keys(v)) if (key !== "model" && key !== "effort") errors.push(`${at}.${key}: unknown key (known: model, effort)`);
  const { model, effort } = v;
  if (typeof model !== "string" || model.trim() === "") errors.push(`${at}.model: must be a non-empty string, is ${show(model)}`);
  else if (harness === "opencode" && !/^[^/\s]+\/\S+$/.test(model)) errors.push(`${at}.model: OpenCode takes provider/model, is ${show(model)}`);
  if (effort !== undefined && effort !== null && (typeof effort !== "string" || effort.trim() === "")) errors.push(`${at}.effort: must be a non-empty string or null, is ${show(effort)}`);
  if (errors.length > before) return undefined;
  return { model: model as string, effort: (effort as string | null | undefined) ?? null };
}

/**
 * The block `orchestrator` of a project profile with the defaults filled in. A value that does not pass is an entry
 * in `errors` and the default stays – `config` is always complete, but a caller must not start a run on `errors`.
 */
export function loadOrchestratorConfig(profile: Record<string, unknown>): { config: OrchestratorConfig; errors: string[] } {
  const config = structuredClone(DEFAULT_ORCHESTRATOR_CONFIG);
  const errors: string[] = [];
  const raw = isObj(profile) ? profile.orchestrator : undefined;
  if (raw === undefined) return { config, errors };

  section(raw, "orchestrator", errors, {
    harness: (v, at) => {
      if ((HARNESSES as readonly unknown[]).includes(v)) config.harness = v as HarnessName;
      else errors.push(`${at}: must be ${HARNESSES.join(" or ")}, is ${show(v)}`);
    },
    maxParallel: (v, at) => {
      if (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_PARALLEL) config.maxParallel = v as number;
      else errors.push(`${at}: must be a whole number from 1 to ${MAX_PARALLEL}, is ${show(v)}`);
    },
    limits: (v, at) => {
      section(v, at, errors, Object.fromEntries(
        (Object.entries(LIMIT_FIELDS) as [keyof Limits, Kind][]).map(([key, kind]) => [key, take(errors, kind, (value) => ((config.limits as unknown as Obj)[key] = value))]),
      ));
    },
    steps: (v, at) => {
      section(v, at, errors, Object.fromEntries(STEP_NAMES.map((step) => [step, (value: unknown, stepAt: string) => {
        section(value, stepAt, errors, Object.fromEntries(HARNESSES.map((harness) => [harness, (choice: unknown, choiceAt: string) => {
          const parsed = modelChoice(choice, choiceAt, harness, errors);
          if (parsed !== undefined) config.steps[step][harness] = parsed;
        }])));
      }])));
    },
    claude: (v, at) => {
      section(v, at, errors, {
        permissionMode: (mode, modeAt) => {
          if ((PERMISSION_MODES as readonly unknown[]).includes(mode)) config.claude.permissionMode = mode as (typeof PERMISSION_MODES)[number];
          else errors.push(`${modeAt}: must be ${PERMISSION_MODES.join(" or ")}, is ${show(mode)}`);
        },
      });
    },
    worktree: (v, at) => {
      section(v, at, errors, {
        root: (root, rootAt) => {
          if (root === null || (typeof root === "string" && root.trim() !== "")) config.worktree.root = root;
          else errors.push(`${rootAt}: must be a non-empty string or null, is ${show(root)}`);
        },
        setup: stringList(errors, (list) => (config.worktree.setup = list), true),
        copy: stringList(errors, (list) => (config.worktree.copy = list), false),
      });
    },
    gates: (v, at) => {
      section(v, at, errors, {
        exclusive: take(errors, "bool", (value) => (config.gates.exclusive = value)),
        e2e: take(errors, "bool", (value) => (config.gates.e2e = value)),
      });
    },
    finish: (v, at) => {
      section(v, at, errors, {
        push: take(errors, "bool", (value) => (config.finish.push = value)),
        pullRequest: take(errors, "bool", (value) => (config.finish.pullRequest = value)),
      });
    },
  });
  return { config, errors };
}
