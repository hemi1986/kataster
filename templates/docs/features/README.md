# Feature specs

One file per feature, `docs/features/<slug>.md` (`<slug>` as in the stories' `feature:`). It holds what exists nowhere
else: the goal, the limit and the interactions between the stories of the feature. A rule that holds after the feature
is done lives in `docs/domain/events.yaml`; the spec names its ID. Scenarios belong to the stories.

```markdown
---
feature: order-refunds
title: Refund an order
---

## Goal
## Out of scope
## Interactions
- ST-041, ST-044 · HS-12 – What the two stories must agree on.
- ST-042, ST-043 · temporary – A state that holds until ST-043 is done.
```

- The three headings, in this order, in English. `- none` where there is nothing to say. At most 800 words.
- An interaction names two or more stories and one rule ID (`AGG`, `CMD`, `EVT`, `POL`, `RM`, `HS`) or `temporary`.
  The stories are ordered through `depends_on`; the last one builds and tests the interaction.
- The closing story (`type: feature-check`) holds the scenarios of the whole feature.
- Written by `/feature`, final when the closing story is `done`. A later change is a new feature.
- Check it: `node .claude/skills/user-stories/scripts/lint-story.ts docs/features/<slug>.md`
