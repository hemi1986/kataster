# Foundation stories
The first stories build what all others rely on, so they also set up the workflow's tooling:
- A single quality command in the repository's task runner (e.g. `npm run verify`) that runs
  `node .claude/skills/implement/scripts/verify.ts`. CI runs the same command.
- Scripts for `lint` (including module-boundary rules), `typecheck`, `test` and, when there are browser tests,
  `test:e2e`. Record them under `commands` in `.claude/project.json` – verify and the hooks read them there.
  A complexity limit goes into the linter only when the story names one, with that number.
- The application's lint and type-check configs exclude `.claude/` and `docs/`; the tooling has its own tsconfig.
- The hooks use Prettier, ESLint, `tsc` and Vitest when they are installed in the app's `node_modules`. With a
  different toolchain, adapt `.claude/hooks/stop-gate.ts` and `code-check.ts` – they are plain Node.
- **After the foundation exists** write `docs/engineering/conventions.md` from what now exists (not before):
  module layout, how a command runs (transaction, journal, authorization, version check), a read model, a
  time-based rule (and the time zone "today" is taken in), UI texts, test data builders and the fixed clock, **input
  and errors** (a request body that is not the expected shape, how text input is normalised before it is checked and
  stored, which limits exist), and the **seam catalog** – which seam each kind of code is tested at. The user
  approves it; then re-check the stories that depend on the foundation's results. What the conventions leave open,
  a worker decides with a default (`WORKER.md`) – the fewer such decisions, the fewer to confirm afterwards.
