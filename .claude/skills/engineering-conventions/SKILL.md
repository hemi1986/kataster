---
name: engineering-conventions
description: How code is built here - modules, commands, events, policies, read models, seams, test data. Read before planning or writing code for a story, and in reviews.
---

# Engineering Conventions

The conventions themselves live in **`docs/engineering/conventions.md`** – they are repository-specific and grow
with the code. This skill is the rule for using them:

1. **Read `docs/engineering/conventions.md` before writing code for a story.** It overrides general preferences.
   If the file is missing or still full of `[OPEN]` markers, say so: the conventions are written after the
   foundation stories exist (or by `/adopt` for an existing codebase), not before.
2. **The seam catalog lives there.** `/implement` only stops for the user when a story needs a seam that is not in
   the catalog; seams in the catalog are pre-approved.
3. **When code and conventions disagree, raise it** – don't silently follow either. A change to the conventions is
   a decision for the user, and `/retro` is the place to propose it.

The document must answer, at minimum:

| Topic | Question it answers |
|---|---|
| Module layout | Which directories exist, what belongs in each, which imports are allowed across them? |
| Commands and events | How does a command run (transaction, authorization, version check)? Where do domain events go? How are automatic policies triggered? |
| Input and errors | What does a command answer to a request that is not the expected shape? How is text input normalised before it is checked and stored, which values count as equal, which limits exist (or "none unless a story names one")? |
| Read models | Where do queries live, how do they stay out of the write path? |
| Time-based rules | How is "now" injected so due/overdue rules are testable, and in which time zone is "today" taken? |
| UI and texts | Where do texts live, in which language(s), which shared frames/components exist? |
| Test data and seams | Test data builders, fixed clock, database per run – and the seam catalog: which seam each kind of code is tested at. |

`templates/conventions.md` in the Kataster package is the starting point the installer copies to
`docs/engineering/conventions.md`.

## What is written down

**Only what the code does not show.** A doc holds a reason, a decision, a domain rule or a constraint from outside. What
a reader gets from code, types, tests or configuration is not described again. A fact has one place; everything else
links to it.

**No comments in code.** Say it with a name, a type or a test. A reason goes into the doc that owns it – an ADR,
`docs/domain/events.yaml`, `docs/engineering/conventions.md` – and the code links there: `// ADR-0007`,
`// docs/engineering/conventions.md#time-based-rules`. What stays allowed:

- such a link, alone on its line, where a reader would otherwise "fix" something deliberate;
- domain IDs (`CMD-…`, `EVT-…`);
- what a tool reads: directives, licence headers, markers of generated code.

Code you change loses its old comments; a reason worth keeping moves into its doc first. Files the story does not touch
stay as they are. `docs/engineering/conventions.md` can set another rule, for example doc comments on a published API.
