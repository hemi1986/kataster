# Batch (`--batch ST-B,ST-C` in a worker's task)

Read after `WORKER.md`; this file says what changes. Your task names a **batch**: `ST-NNN` is its lead, the stories
after `--batch` depend on it in a chain. You build them all on the lead's branch, in the order given, and end with
one report. Every call of `worker.ts` carries the lead's ID.

1. **Start** with the list as the task gives it:
   `node .claude/skills/implement/scripts/worker.ts start ST-NNN --base <branch> --batch ST-B,ST-C`
2. **Build story by story.** For each story, the lead first: its context pack (`story-context.ts ST-X`),
   `story-status.ts ST-X in-progress --no-tracker`, steps 2 to 3 of `SKILL.md` with the phase markers on `ST-X`.
   The status call is refused while the story before it has a scenario without its test or an unticked checklist
   item: finish that story first.
3. **Every story keeps its own trace.** A test is titled `ST-X: <scenario title>` and a commit starts with `ST-X:`,
   with the ID of the story it belongs to – never the lead's for another story's work.
4. **One verify for the batch:** step 4 once, after the last story, marked on the lead. While building, run the
   tests of the story at hand as `tdd` says.
5. **Report once:** one details file for the batch; a decision, a new term or a `riskFound` names its story
   (`ST-B: …`).
   `node .claude/skills/implement/scripts/worker.ts report ST-NNN --base <branch> --result <result> --batch ST-B,ST-C --details .kataster/details/ST-NNN-report.json`

**A story of the batch that cannot be built is left out, with every story after it.** *When the story is wrong*
applies to it, or it needs a decision nobody made: leave it `ready` and untouched, build what comes before it, and
report with `--batch` naming only the stories built after the lead (no `--batch` when the lead alone was built) and

```json
"left": [{ "story": "ST-C", "reason": "<why the batch was built without it>" }]
```

for each story left out. The orchestrator puts them back into the plan. A story that is already `in-progress` is
no longer left out: the pass ends `blocked` or `returned-to-review` as for one story, with the story named in the
reason. The lead cannot be left out.

**A continuation** keeps the task's `--batch`; a finding names its story, and its fix commit starts with that ID.
