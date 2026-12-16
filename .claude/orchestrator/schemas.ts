/**
 * The JSON Schemas of what the LLM steps hand back. The same object goes to `claude --json-schema` and into the
 * OpenCode prompt, and `lib/json-schema.ts` checks the answer against it.
 *
 * Rules: no `$schema` field (Claude Code rejects versions after draft-07), only keywords `lib/json-schema.ts`
 * knows, `additionalProperties: false` on every level, every field in `required`. What a schema cannot say is
 * checked by `semanticErrors` in `step.ts`.
 */
const text = { type: "string" };
const filled = { type: "string", minLength: 1 };
const object = (properties: Record<string, unknown>) =>
  ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const storyId = { type: "string", pattern: "^ST-[0-9]{3,}$" };
const list = (items: unknown) => ({ type: "array", items });

/** What another story of the feature has to know – the same field in the builder's and in the reviewers' answer. */
const interactions = list(object({ story: storyId, effect: filled }));

const question = object({
  question: filled,
  kind: { enum: ["domain", "product", "technical"] },
  evidence: filled,
  options: { type: "array", minItems: 2, items: object({ key: { type: "string", pattern: "^[A-Z]$" }, answer: filled, consequence: filled }) },
  recommended: { type: "string", pattern: "^[A-Z]$" },
});

export const IMPLEMENT_SCHEMA = object({
  result: { enum: ["ready", "blocked", "spec-wrong"] },
  summary: filled,
  criteria: list(object({ criterion: filled, kind: { enum: ["test", "file", "note"] }, ref: filled })),
  resolved: list(object({ id: filled, action: { enum: ["fixed", "skipped", "open"] }, note: text })),
  decisions: list(object({ question: filled, decision: filled, why: filled })),
  questions: list(question),
  newTerms: list(object({ term: filled, meaning: filled })),
  adrProposals: list(object({ title: filled, why: filled })),
  interactions,
  riskFound: text,
});

export const REVIEW_SCHEMA = object({
  verdict: { enum: ["pass", "fix", "block"] },
  summary: filled,
  previous: list(object({ id: filled, state: { enum: ["fixed", "still-open"] } })),
  findings: list(object({
    severity: { enum: ["blocker", "major", "minor"] },
    fixNow: { type: "boolean" },
    mergeBlocker: { enum: ["security", "privacy", "authorization", "injection", "server-error", "rule-bypass", null] },
    area: filled,
    file: filled,
    line: { type: ["integer", "null"] },
    finding: filled,
    source: filled,
    suggestion: filled,
  })),
  questions: list(question),
  interactions,
});
