/**
 * One orchestrator and one drafter per adopt run: `adopt-draft.ts`, the lease, the guard, the caller the hooks append
 * and the write scope of `path-guard.ts --draft` – in a temporary repository, without an agent.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { takeOrchestrator, takeWorker } from "../.claude/lib/lease.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const NOON = "2026-12-07T12:00:00.000Z";
const RUN = "2026-12-07";
const SLUG = "shared-kernel";
const REPORT = `.kataster/adopt/${RUN}/${SLUG}/report.json`;
const STORE = `docs/domain/adoption/questions-${RUN}.json`;
const DOC = "libs/shared-kernel/AGENTS.md";

function git(dir, ...args) {
  const r = spawnSync("git", ["-c", "user.email=adopt@example.test", "-c", "user.name=Adopt", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}
function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
}
const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const json = (dir, path) => JSON.parse(read(dir, path));
const commit = (dir, message) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
};

function node(dir, args, input) {
  const env = { ...process.env, KATASTER_MARATHON_NOW: NOON, KATASTER_METRICS_NOW: NOON, KATASTER_MARATHON_LOCK_WAIT_MS: "300" };
  delete env.KATASTER_STATE_DIR;
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", input, env });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
}
const skill = (dir, name, args) => node(dir, [join(dir, ".claude", "skills", "adopt", "scripts", `${name}.ts`), ...args]);
const st = (dir, ...args) => skill(dir, "adopt-state", args);
const qs = (dir, ...args) => skill(dir, "adopt-questions", args);
const draft = (dir, ...args) => skill(dir, "adopt-draft", args);
const hook = (dir, name, payload, args = []) => node(dir, [join(dir, ".claude", "hooks", name), ...args], JSON.stringify(payload));
const guard = (dir, session, extra = {}) =>
  hook(dir, "marathon-guard.ts", { tool_name: "Bash", tool_input: { command: "git commit -m x" }, session_id: session, ...extra });
const ok = (r) => {
  assert.equal(r.code, 0, r.out);
  return r.out;
};
const no = (r, code, pattern) => {
  assert.equal(r.code, code, r.out);
  assert.match(r.out, pattern);
  return r.out;
};
const summaryOf = (out) => JSON.parse(/^```json\n([^]*)\n```$/m.exec(out)[1]);
const lease = (dir) => json(dir, ".claude/state/adopt-marathon-lease.json");
const KEPT = `.claude/state/adopt-marathon-reports/${SLUG}.json`;

/** shared-kernel ← order and billing, installed. */
let base;
function repository() {
  if (!base) {
    base = mkdtempSync(join(tmpdir(), "kataster-adopt-lease-"));
    const manifest = (name, deps = []) => JSON.stringify({ name, dependencies: Object.fromEntries(deps.map((dep) => [dep, "workspace:*"])) });
    write(base, "package.json", JSON.stringify({ name: "shop", workspaces: ["libs/*", "apps/*"] }));
    write(base, "libs/shared-kernel/package.json", manifest("shared-kernel"));
    write(base, "libs/shared-kernel/src/clock.ts", "export const now = () => new Date();\n");
    write(base, "apps/order/package.json", manifest("order", ["shared-kernel"]));
    write(base, "apps/order/src/order.ts", "export const order = 1;\n");
    write(base, "apps/billing/package.json", manifest("billing", ["shared-kernel"]));
    write(base, "apps/billing/src/invoice.ts", "export const invoice = 1;\n");
    ok(node(base, [join(root, "bin", "kataster.mjs"), "init", base, "--yes", "--no-install"]));
    mkdirSync(join(base, ".claude", "node_modules"), { recursive: true });
    cpSync(join(root, ".claude", "node_modules", "yaml"), join(base, ".claude", "node_modules", "yaml"), { recursive: true });
    git(base, "init", "-q", "-b", "main");
    // No background maintenance: a detached `git maintenance` moving objects while the template is copied failed CI.
    git(base, "config", "maintenance.auto", "false");
    git(base, "config", "gc.auto", "0");
    commit(base, "base");
  }
  const dir = mkdtempSync(join(tmpdir(), "kataster-adopt-lease-copy-"));
  copyRepo(base, dir);
  return dir;
}

function planned(dir, ...args) {
  ok(st(dir, "start-run", ...args));
  ok(skill(dir, "repo-map", []));
  commit(dir, "adopt: repository map");
  ok(st(dir, "plan"));
  return dir;
}

function claimed(dir, ...args) {
  ok(st(dir, "claim", SLUG, ...args));
  for (const lens of ["structure", "language", "architecture"]) write(dir, `.kataster/adopt/${RUN}/${SLUG}/evidence/${lens}.md`, `# ${lens}\n`);
  ok(st(dir, "evidence", SLUG, ...args));
  return dir;
}

const report = (extra = {}) => ({
  report: "adopt-drafter", slice: SLUG, mode: "draft", result: "drafted",
  drafted: { ids: [], terms: [], adrs: [], docs: [DOC] }, hotspots: [], builtOn: [],
  questions: [{
    key: "q1", kind: "intent", question: "What is the kernel for?", evidence: [{ ref: "libs/shared-kernel/src/clock.ts:1" }],
    options: [
      { key: "A", answer: "The clock.", consequence: "The draft stays.", keepsDraft: true },
      { key: "B", answer: "More.", consequence: "The slice is revised.", keepsDraft: false },
    ],
    recommended: "A", affects: { ids: [], terms: [] }, anchor: {}, after: [],
  }],
  ...extra,
});
const fileReport = (dir, extra, path = REPORT) => write(dir, path, JSON.stringify(report(extra)));
const handIn = (dir, ...args) => draft(dir, "report", SLUG, "--file", REPORT, ...args);

test("adopt-draft start: only the claimed slice with its evidence, and it names what the drafter is given", () => {
  const dir = repository();
  no(draft(dir, "start", SLUG), 1, /No adopt run/);
  planned(dir);
  no(draft(dir, "start", SLUG), 1, /shared-kernel is not claimed – a drafter drafts the slice it is given/);
  ok(st(dir, "claim", SLUG));
  no(draft(dir, "start", SLUG), 1, /its evidence is not recorded yet/);
  for (const lens of ["structure", "language", "architecture"]) write(dir, `.kataster/adopt/${RUN}/${SLUG}/evidence/${lens}.md`, `# ${lens}\n`);
  ok(st(dir, "evidence", SLUG));

  no(draft(dir, "start", "order"), 1, /order is not claimed \(open claim: shared-kernel\)/);
  no(draft(dir, "start", SLUG, "--revise"), 1, /the run is drafting/i);
  const out = ok(draft(dir, "start", SLUG, "--caller", "claude-code:d1"));
  assert.match(out, /LEASE {8}drafter of shared-kernel, pass 1\n/);
  assert.match(out, /SLICE {8}shared-kernel – draft, pass 1, from [0-9a-f]{7}\n/);
  assert.match(out, /SCOPE {8}\.kataster\/adopt\/2026-12-07\/shared-kernel\/scope\.json/);
  assert.match(out, /EVIDENCE {5}.*\/evidence\/architecture\.md\nEVIDENCE {5}.*language\.md\nEVIDENCE {5}.*structure\.md/);
  assert.match(out, /REPORT {7}write .*report\.json, then `node .*adopt-draft\.ts report shared-kernel --file /);
  assert.deepEqual(lease(dir).worker, { story: SLUG, pass: 1, caller: "claude-code:d1", since: NOON });

  // A newer drafter wins; a person in a terminal takes no lease.
  assert.match(ok(draft(dir, "start", SLUG)), /^SLICE/);
  assert.match(ok(draft(dir, "start", SLUG, "--caller", "claude-code:d2")), /replaces claude-code:d1 \(shared-kernel, pass 1\); its tool calls are blocked/);
  no(draft(dir, "start", SLUG, "--caller", "claude-code:d1"), 1, /replaced as the drafter of run 2026-12-07/);
  assert.equal(guard(dir, "main", { agent_id: "d1" }).code, 2);
  assert.equal(guard(dir, "main", { agent_id: "d2" }).code, 0);

  git(dir, "switch", "-q", "main");
  no(draft(dir, "start", SLUG), 1, /not on the run branch/);
  no(draft(dir, "start"), 2, /needs the slug/);
  no(draft(dir, "start", SLUG, "--file", "x"), 2, /start takes no --file/);
  no(draft(dir, "report", SLUG), 2, /report needs --file/);
  no(draft(dir, "hand-in", SLUG), 2, /Unknown command/);
  assert.match(ok(draft(dir, "--help")), /^Usage:/);
});

test("adopt-draft report: the gate, the report at its work path and kept for a resumed run, the summary", () => {
  const dir = claimed(planned(repository()));
  ok(draft(dir, "start", SLUG, "--caller", "claude-code:d1"));
  no(handIn(dir), 1, /There is no report file/);
  write(dir, REPORT, "{ half");
  no(handIn(dir), 1, /report\.json is not valid JSON/);

  write(dir, DOC, "# shared-kernel\n");
  write(dir, "libs/shared-kernel/src/clock.ts", "export const now = () => 0;\n");
  const elsewhere = ".kataster/details/shared-kernel.json";
  fileReport(dir, {}, elsewhere);
  rmSync(join(dir, REPORT));
  const red = no(draft(dir, "report", SLUG, "--file", elsewhere), 1, /does not pass the gate, nothing was kept:\n {2}- /);
  assert.match(red, /clock\.ts: a draft changes no code[^]*report `blocked`/);
  assert.ok(!existsSync(join(dir, REPORT)) && !existsSync(join(dir, KEPT)), "nothing written");
  git(dir, "checkout", "--", "libs/shared-kernel/src/clock.ts");

  const out = ok(draft(dir, "report", SLUG, "--file", elsewhere, "--caller", "claude-code:d1"));
  assert.deepEqual(summaryOf(out), {
    report: "adopt-drafter", slice: SLUG, mode: "draft", result: "drafted",
    ids: 0, terms: 0, hotspots: 0, questions: 1, findings: 0, builtOn: [], file: REPORT,
  });
  assert.deepEqual(json(dir, REPORT), report(), "filed where the merge reads it");
  const stored = json(dir, KEPT);
  assert.deepEqual([stored.run, stored.slug, stored.pass, stored.caller, stored.at, stored.result], [RUN, SLUG, 1, "claude-code:d1", NOON, "drafted"]);
  assert.equal(stored.startCommit, git(dir, "rev-parse", "HEAD"));
  assert.match(stored.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(stored.report, report());
  assert.ok(!existsSync(join(dir, STORE)), "the store is the merge's");
  assert.match(ok(st(dir, "resume")), /REPORT {7}shared-kernel – pass 1 ended with 'drafted'/);

  ok(qs(dir, "merge", SLUG));
  no(handIn(dir), 1, /merged into the store already/);
});

test("adopt-draft report: blocked is a result, and needs no green gate", () => {
  const dir = claimed(planned(repository()));
  write(dir, "libs/shared-kernel/src/clock.ts", "export const now = () => 0;\n");
  write(dir, REPORT, JSON.stringify({ report: "adopt-drafter", slice: SLUG, mode: "draft", result: "blocked" }));
  no(handIn(dir), 1, /required field 'reason'/);
  write(dir, REPORT, JSON.stringify({ report: "adopt-drafter", slice: SLUG, mode: "draft", result: "blocked", reason: "two domains" }));
  assert.deepEqual(summaryOf(ok(handIn(dir))), { report: "adopt-drafter", slice: SLUG, mode: "draft", result: "blocked", reason: "two domains", file: REPORT });
  assert.match(ok(st(dir, "resume")), /ended with 'blocked'[^]*park the draft/);
});

test("a resumed run supersedes the orchestrator and the drafter before it; the old drafter is refused and blocked", () => {
  const dir = claimed(planned(repository()), "--caller", "claude-code:first");
  ok(draft(dir, "start", SLUG, "--caller", "claude-code:d1"));
  write(dir, DOC, "# half\n");
  assert.equal(guard(dir, "first").code, 0);
  assert.equal(guard(dir, "main", { agent_id: "d1" }).code, 0);

  const resumed = ok(st(dir, "resume", "--caller", "claude-code:second"));
  assert.match(resumed, /SUPERSEDED {3}orchestrator claude-code:first[^]*SUPERSEDED {3}drafter claude-code:d1 \(shared-kernel, pass 1\)[^]*CONTINUE/);

  fileReport(dir);
  no(handIn(dir, "--caller", "claude-code:d1"), 1, /no report – this worker was replaced at .* Stop now/);
  assert.ok(!existsSync(join(dir, KEPT)));
  no(guard(dir, "main", { agent_id: "d1" }), 2, /Blocked: adopt run 2026-12-07 replaced this drafter of shared-kernel at .* Stop: end your turn/);
  no(guard(dir, "first"), 2, /adopt run 2026-12-07 replaced this orchestrator at /);
  no(guard(dir, "first", { tool_name: "Agent", tool_input: {} }), 2, /replaced this orchestrator/);
  no(st(dir, "evidence", SLUG, "--caller", "claude-code:first"), 1, /replaced/);

  const next = ok(draft(dir, "start", SLUG, "--caller", "claude-code:d2"));
  assert.match(next, /LEASE {8}drafter of shared-kernel, pass 2\n[^]*CONTINUE {5}the tree holds 1 uncommitted path\(s\)[^]*AGENTS\.md/);
  no(handIn(dir, "--caller", "claude-code:other"), 1, /claude-code:d2 is the worker of shared-kernel \(pass 2\)/);
  ok(handIn(dir, "--caller", "claude-code:d2"));
  assert.equal(guard(dir, "second").code, 0);
  assert.equal(guard(dir, "main", { agent_id: "d2" }).code, 0);
});

test("a revision: the drafter of a marked slice starts and reports against the commit revise-next recorded", () => {
  const dir = claimed(planned(repository(), "--max-slices", "1"));
  write(dir, DOC, "# shared-kernel\n");
  fileReport(dir);
  ok(qs(dir, "merge", SLUG));
  commit(dir, "adopt shared-kernel: draft");
  ok(st(dir, "slice", SLUG, "drafted"));
  ok(st(dir, "finish"));
  no(draft(dir, "start", SLUG), 1, /is waiting – nothing is drafted/);
  ok(st(dir, "answers-start"));
  no(draft(dir, "start", SLUG), 1, /a slice is only revised: .*start shared-kernel --revise/);
  no(draft(dir, "start", SLUG, "--revise"), 1, /no revision was started – `adopt-questions\.ts revise-next`/);
  const REVISION = ".claude/state/adopt-marathon-revision.json";
  write(dir, REVISION, JSON.stringify({ run: RUN, slug: SLUG, startCommit: git(dir, "rev-parse", "HEAD") }));
  no(draft(dir, "start", SLUG, "--revise"), 1, /not marked for revision/);

  const store = json(dir, STORE);
  store.slices[SLUG].revise = { because: ["Q-001"], ids: [], terms: [] };
  write(dir, STORE, `${JSON.stringify(store, null, 2)}\n`);
  commit(dir, "adopt: Q-001 applied");
  assert.match(ok(qs(dir, "revise-next")), /REVISE {7}shared-kernel – because of Q-001/);
  // The copy for the drafter decides nothing: it lies where the drafter writes.
  write(dir, `.kataster/adopt/${RUN}/${SLUG}/revise.json`, JSON.stringify({ startCommit: "main" }));
  const out = ok(draft(dir, "start", SLUG, "--revise", "--caller", "claude-code:r1"));
  assert.match(out, /SLICE {8}shared-kernel – revise, pass 1[^]*REVISE {7}.*revise\.json[^]*QUESTIONS/);

  write(dir, DOC, "# shared-kernel, revised\n");
  fileReport(dir, { questions: [] });
  no(handIn(dir, "--caller", "claude-code:r1"), 1, /the report is of a draft, but this is a revise/);
  fileReport(dir, { mode: "revise", questions: [], withdrawn: [] });
  assert.equal(summaryOf(ok(handIn(dir, "--caller", "claude-code:r1"))).mode, "revise");
  ok(qs(dir, "merge", SLUG, "--revise"));
});

test("marathon-guard: no scheduling while an adopt run is running, and each kind of run has its own lease", () => {
  const dir = planned(repository(), "--caller", "claude-code:first");
  const cron = { tool_name: "CronCreate", tool_input: {} };
  no(guard(dir, "first", cron), 2, /adopt run 2026-12-07 is running – work scheduled for later \(CronCreate\)/);
  no(guard(dir, "x", { tool_name: "execute", tool_input: { code: "await tools.automation.create({})" }, harness: "opencode" }), 2, /adopt run/);

  // A lease left by a story marathon that ended hides nothing of the adopt run, and its sessions are free.
  const old = takeWorker(takeOrchestrator(takeOrchestrator(null, "r0", "claude-code:a", NOON), "r0", "claude-code:b", NOON), "r0", "ST-001", 1, "claude-code:w", NOON).lease;
  write(dir, ".claude/state/marathon-lease.json", JSON.stringify(old));
  write(dir, ".claude/state/marathon.json", JSON.stringify({ status: "finished", run: "r0" }));
  no(guard(dir, "first", cron), 2, /adopt run/);
  assert.equal(guard(dir, "a").code, 0);

  ok(st(dir, "finish", "--reason", "enough", "--caller", "claude-code:first"));
  assert.equal(guard(dir, "first", cron).code, 0, "outside a running run it is the user's business");
});

function rewrite(dir, command, payload = { session_id: "s1" }) {
  const out = ok(hook(dir, "metrics.ts", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, ...payload }));
  return out ? JSON.parse(out).hookSpecificOutput.updatedInput.command : null;
}
const STATE_CALL = "node .claude/skills/adopt/scripts/adopt-state.ts";
const QUESTIONS_CALL = "node .claude/skills/adopt/scripts/adopt-questions.ts";
const DRAFT_CALL = "node .claude/skills/adopt/scripts/adopt-draft.ts";

test("the hooks tell the adopt scripts who calls – only where the script really runs", () => {
  const dir = repository();
  for (const sub of ["start-run", "plan", "claim", "evidence", "slice", "release", "resume", "answers-start", "finish", "status", "summary"]) {
    assert.equal(rewrite(dir, `${STATE_CALL} ${sub} x`), `${STATE_CALL} ${sub} --caller 'claude-code:s1' x`, sub);
  }
  // Every subcommand of the questions script, those of the answers flow included.
  for (const sub of ["merge", "render", "check", "list", "show", "sync", "applied", "revise-next", "add", "frontier", "closable", "adopted"]) {
    assert.equal(rewrite(dir, `${QUESTIONS_CALL} ${sub}`), `${QUESTIONS_CALL} ${sub} --caller 'claude-code:s1'`, sub);
  }
  assert.equal(
    rewrite(dir, `${DRAFT_CALL} start order`, { session_id: "s1", agent_id: "a7" }),
    `${DRAFT_CALL} start --caller 'claude-code:a7' order`,
  );
  assert.equal(
    rewrite(dir, `${DRAFT_CALL} report order --file r.json`, { session_id: "ses_9", harness: "opencode" }),
    `${DRAFT_CALL} report --caller 'opencode:ses_9' order --file r.json`,
  );
  assert.equal(
    rewrite(dir, `git status && ${QUESTIONS_CALL} merge order && git add -A`),
    `git status && ${QUESTIONS_CALL} merge --caller 'claude-code:s1' order && git add -A`,
  );
  // Text that only mentions the scripts, help, the read-only planner, a caller that is there already, no session.
  assert.equal(rewrite(dir, `echo '${STATE_CALL} claim order'`), null);
  assert.equal(rewrite(dir, "git commit -m 'run adopt-draft.ts report next'"), null);
  assert.equal(rewrite(dir, `${DRAFT_CALL} --help`), null);
  assert.equal(rewrite(dir, "node .claude/skills/adopt/scripts/adopt-plan.ts --json"), null);
  assert.equal(rewrite(dir, `${STATE_CALL} claim --caller x order`), null);
  assert.equal(rewrite(dir, `${STATE_CALL} claim order`, {}), null);
  // What the rewrite makes is a command the script takes.
  planned(dir);
  ok(st(dir, "status", "--caller", "claude-code:s1", "--json"));

  const plugin = read(root, ".opencode/plugins/kataster/index.ts");
  const wired = /if \((command\.includes\("story-metrics\.ts"\).*)\) \{/.exec(plugin)[1];
  const wants = new Function("command", `return ${wired};`);
  for (const command of [`${STATE_CALL} claim x`, `${QUESTIONS_CALL} merge x`, `${DRAFT_CALL} start x`]) assert.equal(wants(command), true, command);
  assert.equal(wants("node .claude/skills/adopt/scripts/slice.ts x"), false);
});

test("the rewrite never takes an adopt command out of a deny or ask rule", () => {
  const dir = repository();
  const home = mkdtempSync(join(tmpdir(), "kataster-home-"));
  const call = (command, payload = {}) => {
    const r = spawnSync(process.execPath, [join(dir, ".claude", "hooks", "metrics.ts")], {
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, session_id: "s1", ...payload }),
      encoding: "utf8",
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.updatedInput.command : null;
  };
  const finish = `${STATE_CALL} finish`;
  assert.equal(call(finish), `${finish} --caller 'claude-code:s1'`);
  for (const effect of ["deny", "ask"]) {
    write(dir, ".claude/settings.local.json", JSON.stringify({ permissions: { [effect]: [`Bash(${finish})`] } }));
    assert.equal(call(finish), null, effect);
    assert.equal(call(`git status && ${finish}`), null, "compound");
    assert.equal(call(`${STATE_CALL} resume`), `${STATE_CALL} resume --caller 'claude-code:s1'`, "other commands are rewritten");
  }
  rmSync(join(dir, ".claude", "settings.local.json"));
  const config = read(dir, ".opencode/opencode.jsonc");
  write(dir, "opencode.json", JSON.stringify({ permission: { bash: { [finish]: "ask" } } }));
  assert.equal(call(finish, { harness: "opencode", session_id: "ses_1" }), null);
  assert.equal(read(dir, ".opencode/opencode.jsonc"), config);
});

test("path-guard --draft allows the documents of a draft and blocks everything else", () => {
  const dir = repository();
  const guarded = (file) => hook(dir, "path-guard.ts", { cwd: dir, tool_input: { file_path: file } }, ["--draft"]);
  for (const path of [DOC, "apps/order/src/domain/AGENTS.md", "CONTEXT.md", "docs/domain/events.yaml", ".claude/rules/order.md", REPORT, join(dir, DOC)]) {
    assert.equal(guarded(path).code, 0, path);
  }
  no(guarded("libs/shared-kernel/src/clock.ts"), 2, /may not write 'libs\/shared-kernel\/src\/clock\.ts' – a draft changes no code/);
  no(guarded("AGENTS.md"), 2, /hard conventions/);
  no(guarded("docs/domain/context-map.md"), 2, /target context map/);
  no(guarded(STORE), 2, /not the drafter's/);
  no(guarded("docs/domain/../../src/x.ts"), 2, /may not write 'src\/x\.ts'/);
  no(guarded("/etc/hosts"), 2, /outside the project/);
  // The glossary files of the profile are the drafter's too.
  no(guarded("docs/glossary.md"), 2, /a draft changes no code/);
  const profile = json(dir, ".claude/project.json");
  write(dir, ".claude/project.json", JSON.stringify({ ...profile, glossary: ["docs/glossary.md"] }));
  assert.equal(guarded("docs/glossary.md").code, 0);
});

/** A template repository copied; once more from scratch if a file vanished under the copy (seen on CI). */
function copyRepo(from, to) {
  try {
    cpSync(from, to, { recursive: true });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true });
  }
}
