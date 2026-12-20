/**
 * What a harness adapter looks like to the orchestrator: one request in, one reply out, whatever the harness is.
 * Types only – the adapters (`opencode.ts`, `claude.ts`) come with their own tasks.
 */
import type { HarnessName, StepName } from "../types.ts";

export interface ModelChoice {
  /** Claude: alias or model ID. OpenCode: `provider/model`. */
  model: string;
  /** Claude: `--effort`. OpenCode: `variant`. */
  effort: string | null;
}

export interface StepRequest {
  step: StepName;
  story: string;
  /** Worktree of the story. */
  cwd: string;
  /** Agent name: `story-builder`, `code-reviewer`, `acceptance-tester`. */
  agent: string;
  prompt: string;
  schema: Record<string, unknown>;
  model: ModelChoice | null;
  /** Continue this session; null = a new session. */
  session: string | null;
  env: Record<string, string>;
  timeoutMs: number;
  /** What is left of the budget; only Claude can enforce it. */
  budgetUsd: number | null;
  signal: AbortSignal;
}

export interface StepUsage { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number | null }

/**
 * `unavailable`: the provider or the way to it is down for now (5xx, a lost connection) – nothing the story did. The
 * step waits and goes on. Its reply names a `session` only when the prompt reached it; null means: send it again.
 */
export type FailureKind = "auth" | "rate-limit" | "unavailable" | "timeout" | "aborted" | "session-not-found" | "budget" | "crash";

export type StepReply =
  | { ok: true; session: string; output: unknown; text: string; usage: StepUsage; denials: string[] }
  | { ok: false; session: string | null; failure: FailureKind; detail: string; retryAfterMs: number | null; usage: StepUsage };

export interface PreflightIssue { level: "error" | "warning"; message: string }

/** A story the run may build, with its planned paths and its branch – for the checks before the run. */
export interface PreflightStory { id: string; touches: string[]; branch?: string | null }

export interface HarnessAdapter {
  readonly name: HarnessName;
  /** Without a model call: program there, version, agents there, permissions plausible. */
  preflight(root: string, stories?: PreflightStory[]): Promise<PreflightIssue[]>;
  open(root: string, env: Record<string, string>): Promise<void>;
  /** Never throws; every failure is a StepReply with ok: false. `output` is undefined when no JSON was found. */
  run(request: StepRequest): Promise<StepReply>;
  close(): Promise<void>;
}
