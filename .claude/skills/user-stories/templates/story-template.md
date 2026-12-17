---
id: ST-001
title: Short, domain-level title
type: domain
context: BC-Example
aggregate: AGG-Example
command: CMD-Example
ui: false
priority: should
size: null
risk: medium   # low | medium | high – decides the review lane (user-stories skill, "Risk decides the lane")
events: [EVT-Example]
depends_on: []
touches: []    # paths or globs the story is expected to change, relative to the repo, e.g. src/orders/** – planning, not a specification
labels: []
status: draft
# feature: <slug> – the /feature run that derived it; keep the label feature:<slug> beside it
# sources: [docs/research/<topic>.md, https://…] – required for risk: high and the configured labels
# external: { provider: github|jira, key: "…", url: "…" } – written by /backlog, never by hand
---

## Story
As a <role>, I want <goal>, so that <benefit>.

## Context
<Trigger, preconditions, business rules – from the command's rules and its aggregate's invariants>

## Acceptance Criteria

Scenario: <Happy path>
  Given <initial situation>
  When <action>
  Then <observable outcome>

Scenario: <Error or edge case>
  Given <initial situation>
  When <action>
  Then <observable outcome>

## Out of Scope
- …

## Open Questions
- none
