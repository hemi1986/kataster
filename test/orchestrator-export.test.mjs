import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { exportRunSessions, modelSteps, scriptExporter } from "../.claude/orchestrator/export.ts";
import { builds, launch, project, RUN, run } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// `kataster staffellauf export` (T14): one file per session, `index.json` with every model step
// --------------------------------------------------------------------------
const here = dirname(fileURLToPath(import.meta.url));
const toolkit = resolve(here, "..");

const step = (n, name, round, session) => ({ step: name, n, round, harness: name === "gates" || name === "merge" ? null : "claude", session, model: null, startedAt: "2026-12-15T10:00:00.000Z", ms: 1, usage: null, result: "ok" });

test("a session that goes on over two rounds is one file; a session that is not found and a step without one are in the index without a file", () => {
  const scratch = mkdtempSync(join(tmpdir(), "kataster-run-export-"));
  const home = join(scratch, "claude-home");
  // Claude Code keeps its transcripts below <config>/projects/<project>/ – the session id is enough.
  cpSync(join(here, "fixtures", "export", "claude"), join(home, "projects", "-shop"), { recursive: true });
  const state = {
    run: RUN,
    harness: "claude",
    stories: {
      "ST-001": { id: "ST-001", steps: [step(1, "implement", 0, "sess-export"), step(2, "gates", 0, null), step(3, "code-reviewer", 0, "ses_gone"), step(4, "implement", 1, "sess-export"), step(5, "acceptance-tester", 1, null), step(6, "merge", 1, null)] },
    },
  };
  assert.deepEqual(modelSteps(state).map((x) => x.step.n), [1, 3, 4, 5], "no gates, no merge");

  const out = join(scratch, "out");
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: home, KATASTER_OPENCODE_DB: join(scratch, "none.db") };
  const done = exportRunSessions(state, out, scriptExporter(toolkit, "claude", env));

  assert.deepEqual(done.errors, []);
  assert.equal(done.warnings.length, 2);
  assert.match(done.warnings[0], /ST-001 step 3 \(code-reviewer\): the session was not found/);
  assert.match(done.warnings[1], /step 5 \(acceptance-tester\): the step has no session/);
  const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8"));
  assert.deepEqual(index, done.index);
  assert.deepEqual(index.steps.map((s) => [s.story, s.step, s.n, s.round, s.file]), [
    ["ST-001", "implement", 1, 0, "st-001-01-implement.json"],
    ["ST-001", "code-reviewer", 3, 0, null],
    ["ST-001", "implement", 4, 1, "st-001-01-implement.json"],
    ["ST-001", "acceptance-tester", 5, 1, null],
  ]);
  assert.match(index.steps[1].note, /not found/);
  // The format is the export's own: nothing was added to it, the redaction ran.
  const file = JSON.parse(readFileSync(join(out, "st-001-01-implement.json"), "utf8"));
  assert.equal(file.run.harness, "claude-code");
  assert.ok(!existsSync(join(out, "st-001-04-implement.json")), "one file per session, not per step");
});

test("`kataster staffellauf export`: refuses inside a harness session, names a missing run, and a session it cannot find is a warning", async () => {
  const p = project();
  const r = await launch(p, [builds()]);
  assert.equal(r.state.stories["ST-001"].phase, "done");

  const refused = run(p, ["export", RUN, "--out", "out"], { CLAUDECODE: "1" });
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /not inside a Claude Code or OpenCode session/);
  assert.ok(!existsSync(join(p.dir, "out")));

  const unknown = run(p, ["export", "1999-01-01", "--out", "out"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no run '1999-01-01' here/);
  assert.equal(run(p, ["export", RUN]).status, 2, "--out is needed");

  // The fake builder's session is in no OpenCode database here: a warning, an index without a file, exit 0.
  const done = run(p, ["export", RUN, "--out", "out"], { KATASTER_OPENCODE_DB: join(p.scratch, "none.db") });
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stderr, /warning: ST-001 step 1 \(implement\): the session was not found/);
  const index = JSON.parse(readFileSync(join(p.dir, "out", "index.json"), "utf8"));
  assert.deepEqual(index.steps.map((s) => [s.story, s.step, s.file]), [["ST-001", "implement", null]]);
});

test("`kataster staffellauf export --out` with a relative path belongs to the directory the command was called in", async () => {
  const p = project();
  await launch(p, [builds()]);
  const sub = join(p.dir, "docs");
  mkdirSync(sub, { recursive: true });
  const env = { ...process.env, KATASTER_OPENCODE_DB: join(p.scratch, "none.db") };
  delete env.CLAUDECODE;
  delete env.OPENCODE;
  const r = spawnSync(process.execPath, [join(toolkit, "bin", "kataster.mjs"), "run", "export", RUN, "--out", "sessions"], { cwd: sub, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(sub, "sessions", "index.json")));
  assert.ok(!existsSync(join(p.dir, "sessions")));
});
