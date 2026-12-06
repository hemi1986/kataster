# Prototype (step 1b – only when asked)

Only with `--prototype`, or when the user explicitly asks during the story. A `ui: true` story whose screen shape is
still open was not `ready`; this is the exception that settles it before the test plan. Load the `prototype` skill and
follow it.

1. **Standalone first.** Delegate to `ux-designer`: question, branch (`ui` or `logic`), variants/scenarios, timebox,
   target `docs/prototypes/<slug>/`. It writes the self-contained HTML file. The user decides.
2. **In-app only when the question needs the real page** – an existing route, real data, the real header and
   sidebar. You build the throwaway route or the `?variant=` gate yourself, following the project's routing
   convention; the `ux-designer` defines the question and variants and reviews the result. The prototype stays out of
   the production path and is captured on `prototype/<slug>`.
3. **Capture.** Commit `docs/prototypes/<slug>/` (or the in-app prototype) on `prototype/<slug>`, return to the story
   branch, and write the verdict into the story's `## Context`: `Prototype: prototype/<slug> – <question> – <verdict>`.
   A recurring rule goes to `ux-designer` for `docs/product/ux-guidelines.md`.
4. **Then decide.** If the prototype only settles layout and the scenarios still hold, continue with step 2 of `SKILL.md`. If it
   changes behaviour or a scenario, the story goes back to `review` (see *When the story is wrong* in `SKILL.md`), the main session
   revises it, the spec linter runs and the user approves it again. The branch stays.
