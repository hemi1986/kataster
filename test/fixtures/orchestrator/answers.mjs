/**
 * What the tests of `kataster staffellauf answers` share: typing into the questions document like a user does, and running the
 * command – `applyAnswers`, then the loop with a fake harness for what it returns.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyAnswers } from "../../../.claude/orchestrator/answers.ts";
import { drive, readProfile } from "../../../.claude/orchestrator/driver.ts";
import { openStore } from "../../../.claude/orchestrator/store.ts";
import { createFakeHarness } from "./fake-harness.mjs";
import { NOW } from "./project.mjs";

export const docOf = (p, run = "2026-12-15") => join(p.dir, ".kataster", `questions-${run}.md`);
export const readDoc = (p, run) => readFileSync(docOf(p, run), "utf8");

/** Writes the text after `**Answer:**` of the question's block, as a user would. */
export function type(p, id, text, run) {
  const file = docOf(p, run);
  const doc = readFileSync(file, "utf8");
  const at = doc.indexOf(`### ${id} `);
  assert.ok(at >= 0, `no block for ${id}:\n${doc}`);
  const marker = doc.indexOf("**Answer:**", at) + "**Answer:**".length;
  const end = doc.indexOf("\n", marker);
  writeFileSync(file, `${doc.slice(0, marker)} ${text}${doc.slice(end)}`);
}

/** `answers` on the run of `r` (the latest one of the project). `script` is what the harness says if the run goes on. */
export async function answers(p, r, script = [], { now = NOW, maxStories } = {}) {
  let t = now.getTime() + 100_000;
  const clock = () => new Date((t += 1000));
  const profile = readProfile(p.dir);
  const applied = applyAnswers({ root: p.dir, config: p.config, profile, now: clock, run: r.state, maxStories });
  assert.ok(applied.ok, applied.detail);
  const out = { applied, adapter: createFakeHarness(script), lines: [], store: r.store, state: r.store.read() };
  if (!applied.go) return out;
  const { store, state } = applied.go;
  const result = await drive(state, { adapter: out.adapter, store, config: p.config, root: p.dir, now: clock, signal: new AbortController().signal, say: (l) => out.lines.push(l) });
  return { ...out, result, store, state: store.read() };
}

export const lineOf = (a, id) => a.applied.lines.find((l) => l.startsWith(`${id} `));
export const openQuestionsOf = (dir) => readFileSync(join(dir, "docs/stories/OPEN_QUESTIONS.md"), "utf8");
export const storeOf = (p, run = "2026-12-15") => openStore(p.dir, run).readQuestions();
