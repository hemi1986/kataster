// A stand-in for a harness adapter (`HarnessAdapter`, `.claude/orchestrator/harness/types.ts`): it works through a list of
// functions, one per call of `run`, each `(request, call) => StepReply`. A function may do what a model does – write a file
// and commit it in `request.cwd` – and then answer. It is the adapter of every test of the run that is not about an adapter.
//
//   const adapter = createFakeHarness([
//     (request) => { commit(request.cwd, "src/a.ts", "export {};\n", "ST-001: a"); return ok(implemented()); },
//     () => failure("rate-limit", "slow down", { retryAfterMs: 60_000 }),
//   ]);
//   adapter.calls   the requests so far (the signal left out)
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const ZERO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null };

export function createFakeHarness(script, { name = "opencode", preflight = [] } = {}) {
  const queue = [...script];
  const calls = [];
  const adapter = {
    name,
    calls,
    opened: 0,
    closed: 0,
    async preflight() { return preflight; },
    async open() { adapter.opened += 1; },
    async run(request) {
      const { signal: _signal, ...plain } = request;
      calls.push(plain);
      const next = queue.shift();
      if (!next) return failure("crash", "the fake harness has no answer left for this call");
      return next(request, calls.length);
    },
    async close() { adapter.closed += 1; },
    /** Calls the script still holds. */
    get left() { return queue.length; },
  };
  return adapter;
}

/** A good answer. `output` is what the model said as JSON; the text is made from it unless given. */
export function ok(output, { session = "ses_1", text, usage = {}, denials = [] } = {}) {
  return {
    ok: true,
    session,
    output,
    text: text ?? (output === undefined ? "no json here" : JSON.stringify(output)),
    usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, costUsd: null, ...usage },
    denials,
  };
}

/** A failed call: `failure` is the kind of `FailureKind`. */
export function failure(kind, detail = kind, { session = null, retryAfterMs = null, usage = {} } = {}) {
  return { ok: false, session, failure: kind, detail, retryAfterMs, usage: { ...ZERO_USAGE, ...usage } };
}

/** A valid result of the builder; fields can be overridden. */
export const implemented = (over = {}) => ({
  result: "ready",
  summary: "Built it.",
  criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }],
  resolved: [],
  decisions: [],
  questions: [],
  newTerms: [],
  adrProposals: [],
  interactions: [],
  riskFound: "",
  ...over,
});

/** A valid review that passes; fields can be overridden. */
export const reviewed = (over = {}) => ({ verdict: "pass", summary: "Nothing to fix.", previous: [], findings: [], questions: [], interactions: [], ...over });

export const finding = (over = {}) => ({
  severity: "major",
  fixNow: false,
  mergeBlocker: null,
  area: "naming",
  file: "src/helper.ts",
  line: 3,
  finding: "The name says nothing.",
  source: "docs/engineering/conventions.md",
  suggestion: "Name it after the domain term.",
  ...over,
});

export const question = (over = {}) => ({
  question: "Which rounding?",
  kind: "domain",
  evidence: "The story does not say.",
  options: [{ key: "A", answer: "Round up", consequence: "Customers pay more" }, { key: "B", answer: "Round down", consequence: "The shop loses cents" }],
  recommended: "A",
  ...over,
});

/** What a model does with its tools: write a file in the worktree and commit it, with the repository's identity. */
export function commit(cwd, path, content, message) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content, "utf8");
  for (const args of [["add", "--", path], ["-c", "user.email=t@example.test", "-c", "user.name=T", "commit", "-q", "-m", message]]) {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  }
}
