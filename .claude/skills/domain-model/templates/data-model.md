# Logical Data Model

> Stack-neutral. Source: `docs/domain/events.yaml`. As of: <date>

## Overview

```mermaid
erDiagram
    AGGREGATE_A ||--o{ ENTITY_B : contains
```

## Aggregates

<!-- One `### AGG-… – <name>` block per aggregate, exactly this heading form: the context pack
     (`story-context.ts`) finds the block of a story's aggregate by the ID in the heading. -->

### AGG-… – <Aggregate name> (context `BC-…`)

**Invariants**
- …

**Lifecycle**

```mermaid
stateDiagram-v2
    [*] --> StateA : EVT-…
    StateA --> StateB : EVT-…
```

| Element | Kind (root/entity/VO) | Attribute | Domain type | Required | Source (event/read model) |
|---|---|---|---|---|---|
| … | Root | … | … | yes | EVT-… |

**Open points:** HS-…
