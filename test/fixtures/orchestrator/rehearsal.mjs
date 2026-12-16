/**
 * Stories and a model for the rehearsal tests (`orchestrator-rehearsal-run.test.mjs`, `orchestrator-rehearsal-real.test.mjs`).
 */
import { write, sh } from "./project.mjs";

export const EVENTS = `hotspots:
  - id: HS-1
    question: "Who may cancel a paid order? Nobody has decided. Ask the shop."
    refs: [CMD-cancel]
  - id: HS-12
    question: "Which rounding applies to the VAT?"
    status: open
  - id: HS-2
    question: "Is the stock reserved at checkout?"
    status: resolved
    resolution: "Yes, at checkout."
    refs: [CMD-reserve]
`;

export const story = (id, slug, { type = "chore", dependsOn = [], feature = null, extra = [], body = "Keep the order module tidy.", criteria = ["The helper is extracted", "The notes are updated"] } = {}) =>
  [
    "---", `id: ${id}`, `title: ${slug.replace(/-/g, " ")}`, `type: ${type}`, "priority: should", "status: ready", "risk: low",
    ...(dependsOn.length ? [`depends_on: [${dependsOn.join(", ")}]`] : []),
    ...(feature ? [`feature: ${feature}`] : []),
    ...extra,
    "---", "", "## Task", body, "", "## Acceptance Criteria", "", ...criteria.map((c) => `- [ ] ${c}`), "",
  ].join("\n");

export const add = (p, id, slug, o) => write(p.dir, `docs/stories/${id}-${slug}.md`, story(id, slug, o));
export const commitAll = (p) => {
  sh(p.dir, "add", "-A");
  sh(p.dir, "commit", "-q", "-m", "more stories");
};

