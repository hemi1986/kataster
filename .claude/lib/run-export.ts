/**
 * Run export – one agent session as a versioned JSON document (`kataster.run`), made to be published.
 *
 * The harness adapters read the session (`Adapter.record`); this file turns their streams into the document:
 *
 *   assemble   streams → run, streams, events (ordered, with start and duration, tokens per step and in total,
 *              time working apart from time waiting for the user)
 *   redact     every string that came from the session goes through `redact.ts` – nothing is exported around it
 *   clip       tool output and diffs are cut to a budget, *after* the redaction, so a secret is never cut in half
 *   check      the document must fit `skills/metrics/schema/run-export.schema.json` and must not hold a known
 *              secret pattern any more – otherwise `RunExportError`. `writeRun` checks before it writes, so
 *              nothing reaches the disk around the gate
 *
 * The format knows no consumer: it says what happened and when, not how to show it. Only what is mapped here is
 * exported – no field carries an id of the harness (session, account, tool call); streams are called `main`,
 * `sub-1`, …, and where a tool printed the run's own session id it is redacted like a name.
 *
 * A *step* is one model response. The harnesses count tokens per response, not per block, so every event a
 * response produced carries its `step` number and the first of them the `tokens` – the events' tokens add up to the
 * run's.
 *
 * No imports from discovery.ts – the export runs before `npm install --prefix .claude`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./config.ts";
import { schemaErrors } from "./json-schema.ts";
import type { Interval, RecordedStream, Step, Tokens, WaitReason } from "./metrics.ts";
import { addTokens, clip as clipIntervals, measure, mergeIntervals, subtract, zeroTokens } from "./metrics.ts";
import type { RedactContext } from "./redact.ts";
import type { Redactor } from "./redact.ts";
import { leaks, redactor } from "./redact.ts";

export const RUN_FORMAT = "kataster.run";
export const RUN_VERSION = 1;
export const RUN_SCHEMA = join(ROOT, ".claude", "skills", "metrics", "schema", "run-export.schema.json");

export type ToolKind = "shell" | "read" | "search" | "edit" | "write" | "web" | "subagent" | "question" | "other";

const TOOL_KINDS: Record<string, ToolKind> = {
  bash: "shell", shell: "shell", powershell: "shell",
  read: "read", notebookread: "read",
  grep: "search", glob: "search", ls: "search", list: "search", toolsearch: "search",
  edit: "edit", multiedit: "edit", notebookedit: "edit", patch: "edit", apply_patch: "edit",
  write: "write",
  webfetch: "web", websearch: "web",
  agent: "subagent", task: "subagent", subagent: "subagent",
  askuserquestion: "question", question: "question",
};
/** What a tool does, whatever its harness calls it (`Bash` and `shell` are both `shell`). */
export const toolKind = (tool: string): ToolKind => TOOL_KINDS[tool.toLowerCase()] ?? "other";

/** A text that may have been cut: `lines` and `chars` describe the whole text, `text` what is left of it. */
export interface Clipped {
  text: string;
  truncated: boolean;
  lines: number;
  chars: number;
}

interface EventBase {
  /** Position in the run, from 0. */
  seq: number;
  /** `id` of the stream the event happened in. */
  stream: string;
  /** When it started (ISO 8601, UTC). */
  at: string;
  /** How long it took; 0 for a point in time. */
  durationMs: number;
  /** The model response the event belongs to – counted through the run, from 1. */
  step?: number;
  /** On the first event of a step: the model and the tokens of the whole response. */
  model?: string | null;
  tokens?: Tokens;
}

export type RunEvent = EventBase &
  (
    | { type: "prompt"; text: string }
    | { type: "thinking" }
    | { type: "text"; text: string }
    | { type: "tool"; tool: string; kind: ToolKind; command?: string; input?: Record<string, unknown>; status: "ok" | "error" | "unfinished"; output?: Clipped }
    | { type: "file-change"; tool: string; path: string; operation: "create" | "edit" | "write"; diff: string; truncated: boolean; additions: number; deletions: number; partial?: true }
    | { type: "subagent-start"; tool: string; agent: string | null; agentType: string; description?: string; prompt: string }
    | { type: "subagent-end"; agent: string | null; status: "ok" | "error"; result?: Clipped }
    | { type: "wait"; reason: WaitReason }
  );

export interface RunStream {
  id: string;
  parent: string | null;
  agentType: string;
  model: string | null;
  start: string;
  end: string;
  durationMs: number;
  workMs: number;
  userWaitMs: number;
  tokens: Tokens;
}

export interface RunDocument {
  format: typeof RUN_FORMAT;
  version: typeof RUN_VERSION;
  generator: { name: "kataster"; version: string };
  run: {
    harness: string;
    harnessVersion: string | null;
    models: string[];
    start: string;
    end: string;
    durationMs: number;
    workMs: number;
    userWaitMs: number;
    tokens: Tokens;
  };
  streams: RunStream[];
  events: RunEvent[];
}

export interface Limits {
  /** Characters of one tool output (and of a subagent's result). */
  maxOutput: number;
  /** Lines of one diff. */
  maxDiffLines: number;
}
export const DEFAULT_LIMITS: Limits = { maxOutput: 2000, maxDiffLines: 400 };

/** A string inside a tool's input is shown, not replayed – a long one (a script, a query) is cut. */
const MAX_INPUT_STRING = 400;

export class RunExportError extends Error {}

const iso = (ms: number): string => new Date(ms).toISOString();
const sumTokens = (list: Tokens[]): Tokens => list.reduce(addTokens, zeroTokens());
const whole = (text: string): Clipped => ({ text, truncated: false, lines: 0, chars: 0 });

function shortInput(value: unknown): unknown {
  if (typeof value === "string") return value.length > MAX_INPUT_STRING ? `${value.slice(0, MAX_INPUT_STRING)}…` : value;
  if (Array.isArray(value)) return value.map(shortInput);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shortInput(v)]));
  return value;
}

/** The model most of a stream's responses came from. */
function primaryModel(stream: RecordedStream): string | null {
  const count = new Map<string, number>();
  for (const m of stream.messages) if (m.model) count.set(m.model, (count.get(m.model) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** A stream's waits, overlapping ones merged – each keeps the reason it started with. */
function waitsOf(stream: RecordedStream): { reason: WaitReason; span: Interval }[] {
  const out: { reason: WaitReason; span: Interval }[] = [];
  const sorted = stream.waitsBy.filter((w) => w.span[1] > w.span[0]).sort((a, b) => a.span[0] - b.span[0]);
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w.span[0] <= last.span[1]) last.span[1] = Math.max(last.span[1], w.span[1]);
    else out.push({ reason: w.reason, span: [w.span[0], w.span[1]] });
  }
  return out;
}

type Draft = { ms: number; durationMs: number; order: number; response: string | null; stream: RecordedStream; type: string; rest: Record<string, unknown> };

/**
 * The document of one run, complete and unredacted – `exportRun` is what a caller wants. `streams` is what
 * `Adapter.record` returned: the main stream and every subagent.
 */
export function assemble(streams: RecordedStream[], generatorVersion: string): RunDocument {
  if (!streams.length) throw new RunExportError("The run has no stream – nothing to export.");
  const main = streams.find((s) => s.parent === null) ?? streams[0];
  const ordered = [main, ...streams.filter((s) => s !== main).sort((a, b) => a.first - b.first)];
  const idOf = new Map<string, string>(ordered.map((s, i) => [s.key, i === 0 ? "main" : `sub-${i}`]));
  const byAgent = new Map<string, RecordedStream>(ordered.map((s) => [s.agent, s]));

  const drafts: Draft[] = [];
  const add = (stream: RecordedStream, ms: number, durationMs: number, response: string | null, { type, ...rest }: { type: string } & Record<string, unknown>): void => {
    drafts.push({ ms, durationMs: Math.max(0, Math.round(durationMs)), order: drafts.length, response, stream, type, rest });
  };

  /** Intervals in which a stream only waited for a subagent it started. */
  const delegated = new Map<string, Interval[]>(ordered.map((s) => [s.key, []]));

  for (const stream of ordered) {
    const answered = new Set<string>();
    for (const step of stream.steps) {
      if (step.kind !== "prompt" && step.response) answered.add(step.response);
      if (step.kind === "prompt") {
        // In a subagent the "prompt" is the task its parent gave it – that is the parent's `subagent-start`.
        if (stream === main) add(stream, step.ts, 0, null, { type: "prompt", text: step.text });
      } else if (step.kind === "thinking") add(stream, step.ts, step.end - step.ts, step.response, { type: "thinking" });
      else if (step.kind === "text") add(stream, step.ts, step.end - step.ts, step.response, { type: "text", text: step.text });
      else addTool(stream, step);
    }
    // A response that left no step (a block type nobody maps) still cost tokens – they stay visible.
    for (const m of stream.messages) if (!answered.has(m.id)) add(stream, m.ts, 0, m.id, { type: "thinking" });
    for (const w of waitsOf(stream)) add(stream, w.span[0], w.span[1] - w.span[0], null, { type: "wait", reason: w.reason });
  }

  function addTool(stream: RecordedStream, step: Extract<Step, { kind: "tool" }>): void {
    const kind = toolKind(step.tool);
    const took = step.end === null ? 0 : step.end - step.ts;
    if (kind === "subagent") {
      const child = step.child ? byAgent.get(step.child) : undefined;
      // A subagent in the background outlives the call that started it; one that is waited for ends with the call.
      const end = child ? Math.max(child.last, step.end ?? step.ts) : step.end;
      if (step.end !== null) delegated.get(stream.key)?.push([step.ts, step.end]);
      const agent = child ? (idOf.get(child.key) ?? null) : null;
      const { input } = step;
      add(stream, step.ts, end === null ? 0 : end - step.ts, step.response, {
        type: "subagent-start",
        tool: step.tool,
        agent,
        agentType: String(input.subagent_type ?? input.agent ?? child?.agentType ?? "subagent"),
        ...(typeof input.description === "string" ? { description: input.description } : {}),
        prompt: typeof input.prompt === "string" ? input.prompt : "",
      });
      if (end === null) return;
      const said = child?.steps.filter((s) => s.kind === "text").pop();
      const result = said?.kind === "text" ? said.text : step.output;
      add(stream, end, 0, null, { type: "subagent-end", agent, status: step.error ? "error" : "ok", ...(result !== null && result !== undefined ? { result: whole(result) } : {}) });
      return;
    }
    if (step.changes.length) {
      for (const change of step.changes) {
        add(stream, step.ts, took, step.response, {
          type: "file-change",
          tool: step.tool,
          path: change.path,
          operation: change.operation,
          diff: change.diff,
          truncated: false,
          additions: 0,
          deletions: 0,
          ...(change.partial ? { partial: true } : {}),
        });
      }
      return;
    }
    const { command, ...rest } = step.input;
    const input = shortInput(kind === "shell" ? rest : step.input) as Record<string, unknown>;
    add(stream, step.ts, took, step.response, {
      type: "tool",
      tool: step.tool,
      kind,
      ...(kind === "shell" ? { command: typeof command === "string" ? command : "" } : {}),
      ...(Object.keys(input).length ? { input } : {}),
      status: step.end === null ? "unfinished" : step.error ? "error" : "ok",
      ...(step.output !== null ? { output: whole(step.output) } : {}),
    });
  }

  // One order for the whole run: by start, the main stream first, then as the harness recorded it.
  const rank = new Map<string, number>(ordered.map((s, i) => [s.key, i]));
  drafts.sort((a, b) => a.ms - b.ms || (rank.get(a.stream.key) ?? 0) - (rank.get(b.stream.key) ?? 0) || a.order - b.order);

  const steps = new Map<string, number>();
  const events = drafts.map((d, seq): RunEvent => {
    const event: Record<string, unknown> = { seq, stream: idOf.get(d.stream.key), at: iso(d.ms), durationMs: d.durationMs, type: d.type };
    if (d.response !== null) {
      const key = `${d.stream.key}|${d.response}`;
      const first = !steps.has(key);
      if (first) steps.set(key, steps.size + 1);
      event.step = steps.get(key);
      const message = first ? d.stream.messages.find((m) => m.id === d.response) : undefined;
      if (message) Object.assign(event, { model: message.model, tokens: message.tokens });
    }
    return { ...event, ...d.rest } as unknown as RunEvent;
  });

  const start = Math.min(...ordered.map((s) => s.first));
  const end = Math.max(...ordered.map((s) => s.last));
  // The run waits for the user while a stream waits and no stream works. A stream that only waits for its subagent
  // does not work – otherwise a subagent's permission prompt would count as the parent's working time.
  const waiting = mergeIntervals(ordered.flatMap((s) => s.waits));
  const working = mergeIntervals(ordered.flatMap((s) => subtract([[s.first, s.last]], [...s.waits, ...(delegated.get(s.key) ?? [])])));
  const userWaitMs = measure(clipIntervals(subtract(waiting, working), [start, end]));

  return {
    format: RUN_FORMAT,
    version: RUN_VERSION,
    generator: { name: "kataster", version: generatorVersion },
    run: {
      harness: main.harness,
      harnessVersion: main.harnessVersion ?? ordered.find((s) => s.harnessVersion)?.harnessVersion ?? null,
      models: [...new Set(ordered.flatMap((s) => s.messages.map((m) => m.model)).filter((m): m is string => Boolean(m)))],
      start: iso(start),
      end: iso(end),
      durationMs: end - start,
      workMs: end - start - userWaitMs,
      userWaitMs,
      tokens: sumTokens(ordered.flatMap((s) => s.messages.map((m) => m.tokens))),
    },
    streams: ordered.map((s): RunStream => {
      const waited = measure(clipIntervals(s.waits, [s.first, s.last]));
      return {
        id: idOf.get(s.key) ?? "main",
        parent: s.parent ? (idOf.get(s.parent) ?? "main") : null,
        agentType: s.agentType,
        model: primaryModel(s),
        start: iso(s.first),
        end: iso(s.last),
        durationMs: s.last - s.first,
        workMs: s.last - s.first - waited,
        userWaitMs: waited,
        tokens: sumTokens(s.messages.map((m) => m.tokens)),
      };
    }),
    events,
  };
}

/** What the exporter itself wrote into an event – ids, enums, times. Never text from the session, so never redacted. */
const OWN_FIELDS = ["type", "stream", "at", "kind", "status", "operation", "reason", "agent"] as const;

/**
 * The document with every string from the session redacted, keys of a tool's input included. The exporter's own
 * values are put back untouched: a user called `main` must not turn the stream id into `<user>`.
 */
export function redactRun(doc: RunDocument, redact: Redactor): RunDocument {
  const own = (from: object, keys: readonly string[]): Record<string, unknown> =>
    Object.fromEntries(keys.filter((k) => k in from).map((k) => [k, (from as Record<string, unknown>)[k]]));
  return {
    ...doc,
    run: { ...redact.deep(doc.run), ...own(doc.run, ["harness", "start", "end"]) } as RunDocument["run"],
    streams: doc.streams.map((s) => ({ ...redact.deep(s), ...own(s, ["id", "parent", "start", "end"]) }) as RunStream),
    events: doc.events.map((e) => ({ ...redact.deep(e), ...own(e, OWN_FIELDS) }) as RunEvent),
  };
}

const lineCount = (text: string): number => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);

/** `text` within `max` characters: its beginning and its end, with a line of its own where the middle was. */
function clipText(text: string, max: number): Clipped {
  const full = { lines: lineCount(text), chars: text.length };
  if (text.length <= max) return { text, truncated: false, ...full };
  const head = Math.ceil(max * 0.6);
  return { text: `${text.slice(0, head)}\n…\n${text.slice(text.length - (max - head))}`, truncated: true, ...full };
}

/** Cuts tool output and diffs to their budget and counts what the whole text had. Changes `doc`. */
export function clip(doc: RunDocument, limits: Limits = DEFAULT_LIMITS): RunDocument {
  for (const e of doc.events) {
    if (e.type === "tool" && e.output) e.output = clipText(e.output.text, limits.maxOutput);
    if (e.type === "subagent-end" && e.result) e.result = clipText(e.result.text, limits.maxOutput);
    if (e.type !== "file-change") continue;
    const lines = e.diff.split("\n");
    e.additions = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++ ")).length;
    e.deletions = lines.filter((l) => l.startsWith("-") && !l.startsWith("--- ")).length;
    e.truncated = lines.length > limits.maxDiffLines;
    if (e.truncated) e.diff = lines.slice(0, limits.maxDiffLines).join("\n");
  }
  return doc;
}

/**
 * The gate before a document is written: it fits the schema and holds no known secret pattern. Throws
 * `RunExportError` – its message names the pattern and the place, never the secret.
 */
export function check(doc: unknown, env: Record<string, string | undefined> = {}): void {
  const invalid = schemaErrors(doc, JSON.parse(readFileSync(RUN_SCHEMA, "utf8")));
  if (invalid.length) {
    throw new RunExportError(`The export does not fit its schema (a bug in the exporter) – nothing was written:\n${invalid.slice(0, 20).map((e) => `  - ${e}`).join("\n")}`);
  }
  const found = leaks(doc, env);
  if (found.length) {
    throw new RunExportError(
      `Export aborted: ${found.length} known secret pattern(s) left after the redaction – nothing was written.\n` +
        `${found.slice(0, 20).map((l) => `  - ${l.kind} in ${l.path}`).join("\n")}\n` +
        "The redaction missed these; pass the text with --redact <text> to remove it, and report the pattern.",
    );
  }
}

export interface ExportResult {
  document: RunDocument;
  /** How often each kind of redaction happened. */
  redactions: Record<string, number>;
}

/** Streams → the document: assembled, redacted and clipped. `writeRun` is the only way it becomes a file. */
export function exportRun(streams: RecordedStream[], options: { generatorVersion: string; redact: Omit<RedactContext, "directories" | "ids">; limits?: Limits }): ExportResult {
  const ids = streams.flatMap((s) => [s.run, s.session, s.agent]).filter((id) => id !== "main");
  const redact = redactor({ ...options.redact, directories: streams.flatMap((s) => s.directories), ids });
  const document = clip(redactRun(assemble(streams, options.generatorVersion), redact), options.limits);
  return { document, redactions: redact.counts };
}

/**
 * Writes the document – after `check`, and only then: a document that breaks the schema or still holds a known
 * secret pattern throws `RunExportError` and leaves no file. `env` is the environment whose secret values count.
 */
export function writeRun(path: string, document: RunDocument, env: Record<string, string | undefined> = {}): void {
  check(document, env);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}
