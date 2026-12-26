---
name: architect
description: Shape the architecture and record decisions (incl. tech stack) as ADRs in docs/adr/. Use for architectural shape, context integration, technology choices, ADRs.
---

# Architecture

Actively build and sharpen the architecture as you design. This is the *active* discipline: challenging decisions, inventing scenarios that stress them, and writing decisions down the moment they crystallise. (Merely *reading* ADRs for context is not this skill. This skill is for when you're changing the architecture, not just consuming it.)

Domain language (the glossary in `CONTEXT.md`), bounded contexts, aggregates and the logical data model belong to the `domain-model` skill. Architecture builds on them: the domain comes first, technology follows.

## File structure

```
/
├── CONTEXT.md                  ← glossary (domain-model skill)
└── docs/
    ├── adr/                    ← architecture decisions (this skill)
    │   ├── 0001-tech-stack.md
    │   └── 0002-...
    ├── architecture/
    │   └── data-model.md       ← logical data model (domain-model skill)
    └── domain/
        ├── context-map.md        ← target map
        ├── context-map.as-is.md  ← as-is snapshot, written only by /adopt
        ├── gap-register.md       ← as-is ↔ target gaps (generated rows + decisions)
        └── events.yaml
```

`docs/domain/context-map.md` is the target; `context-map.as-is.md` is the snapshot recovered by `/adopt`. Do not
write the as-is map from an architecture session – a target decision belongs in the target map.

Once code exists and contexts live in separate modules, context-specific decisions may move next to the code (`src/<context>/docs/adr/`); system-wide decisions stay in `docs/adr/`.

## During the session

### Challenge against existing decisions

When a proposal conflicts with an accepted ADR, call it out immediately: "ADR 0002 says reports work offline, but this assumes a live connection. Do we change 0002?" Once the user has decided, edit that ADR in place – no second file, no change log (*Changing an ADR* in `ADR-FORMAT.md`). Without their decision an accepted ADR stays as it is.

### Trace every decision back to a requirement

Architecture follows documented needs, not taste. Every decision cites its driving requirement with a path (`docs/product/vision.md`, `docs/domain/events.yaml`, a story, a hotspot). No documented requirement → no extra complexity. If the requirement is missing, it's a question for the user or a hotspot, not an assumption. Look up the model and the decisions so far with `node .claude/skills/domain-model/scripts/q.ts` (`q <ID>`, `q context BC-x`, `q adr list`, `q adr NNNN`); read a whole file only to edit it.

### Discuss concrete scenarios

Stress-test decisions with specific scenarios: "A field worker is in a basement without connectivity and wants to record a result – what happens?" "Two people close the same case at the same time." Force precision about the boundaries where the architecture could break.

### Cross-reference with docs and code

When the user states how something works, check `docs/` (and the code, once it exists) for agreement. Surface contradictions: "The data model has one owner per item, but you just said items can be lent with a second owner. Which is right?"

### Prefer the simplest architecture

The simplest architecture that meets the documented requirements is the default. Distributed systems, separate apps or microservices each need a concrete, documented requirement as justification.

### Ask what keeps it testable and affordable

Ask these three; "not needed here" is a valid answer to each.

1. Can the domain core run without clock, randomness, network and database, so that a whole process can be replayed in a test?
2. Which boundaries between modules should a tool check, and from when on?
3. How long may the checks of one change take, and what do they cost once the suite is ten times as large?

### Offer ADRs sparingly

Only offer to create an ADR when all three are true:

1. **Hard to reverse**: the cost of changing your mind later is meaningful
2. **Surprising without context**: a future reader will wonder "why did they do it this way?"
3. **The result of a real trade-off**: there were genuine alternatives and you picked one for specific reasons

If any of the three is missing, skip the ADR. A new answer to a question an ADR already covers changes that ADR. Use the format in [ADR-FORMAT.md](./ADR-FORMAT.md). New ADRs always start as `proposed`; **only the user sets `accepted`**.

### Keep the decision log readable

When the user asks to tidy the decisions, or `docs/adr/` has grown past what a person reads in one sitting, follow
[HYGIENE.md](./HYGIENE.md). It starts from `q adr hygiene` and ends with proposals – the user decides each one.

### The tech stack decision

Decide only after the event storming and a rough domain model exist; before that the facts are missing. Follow [TECH-STACK.md](./TECH-STACK.md).
