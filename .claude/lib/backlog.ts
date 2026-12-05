/**
 * The backlog provider contract and its local representation.
 *
 * The story file is always the same Markdown document: YAML frontmatter plus the domain body. In `local` mode those
 * files *are* the backlog. With `github` or `jira`, the tracker is the source of truth and `docs/stories/` is the
 * local mirror:
 *
 *   - a story keeps its stable `ST-NNN` id (tests are titled `ST-NNN: <scenario>`) and gets
 *     `external: { provider, key, url }`
 *   - the issue body carries the story body plus a machine-readable `<!-- kataster:story … -->` block, so a pull can
 *     restore every field even where the tracker has no field for it
 *   - facets the tracker *does* have (status, priority, type, context, size, risk) also become managed labels (and,
 *     for Jira, the priority field); on a pull they win over the machine block
 *
 * This module is deterministic and does no network I/O. `backlog-github.ts` talks to `gh`, `backlog-jira.ts`
 * prepares and consumes the MCP payloads, and the skills own the Jira tool calls.
 */
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Document, isMap, isScalar, isSeq, parse as parseYaml, parseDocument, Scalar, stringify as stringifyYaml } from "yaml";
import * as d from "./discovery.ts";
import { isManagedLabel, labelPrefix, type BacklogConfig } from "./config.ts";

// --------------------------------------------------------------------------
// Types
// --------------------------------------------------------------------------
export interface ExternalRef {
  provider: "github" | "jira";
  key: string;
  url?: string;
}

export interface IssuePayload {
  title: string;
  body: string;
  labels: string[];
  status: string;
}

export interface RemoteIssue {
  key: string;
  url?: string;
  title: string;
  body: string;
  labels: string[];
  /** GitHub: open/closed. Jira leaves this undefined. */
  state?: "open" | "closed";
  /** Jira: the tracker status name (e.g. "In Progress"). */
  status?: string;
  /** Jira: the tracker priority name (e.g. "High"). */
  priority?: string;
}

/** Jira labels allow only letters, numbers and a few separators. */
const sanitizeJiraLabel = (label: string): string => label.replace(/[^A-Za-z0-9_.-]/g, "-");

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const META_RE =
  /(?:<!--\s*kataster:story\s*\r?\n([\s\S]*?)\r?\n\s*-->|```kataster-story[ \t]*\r?\n([\s\S]*?)\r?\n```)/;
const ID_PREFIX_RE = /^(ST-\d{3,})\s*:\s*/;

// --------------------------------------------------------------------------
// External reference in the story frontmatter
// --------------------------------------------------------------------------
export function externalOf(story: d.Story): ExternalRef | null {
  const ext = story.meta.external;
  if (!ext || typeof ext !== "object") return null;
  if (typeof ext.key !== "string" || !ext.key) return null;
  if (ext.provider !== "github" && ext.provider !== "jira") return null;
  return { provider: ext.provider, key: ext.key, url: typeof ext.url === "string" && ext.url ? ext.url : undefined };
}

/** Writes (or replaces) the `external:` block without re-formatting the rest of the frontmatter. */
export function setExternal(story: d.Story, external: ExternalRef): void {
  const text = readFileSync(story.path, "utf8");
  const end = text.indexOf("\n---", 4);
  if (end === -1) throw new Error(`${d.rel(story.path)}: frontmatter is not closed with '---'`);
  let front = text.slice(4, end);
  front = front.replace(/\nexternal:\n(?:[ \t]+.*\n)*/g, "\n");
  const block =
    "external:\n" +
    `  provider: ${external.provider}\n` +
    `  key: ${JSON.stringify(external.key)}\n` +
    `  url: ${JSON.stringify(external.url ?? "")}\n`;
  front = `${front.trimEnd()}\n${block}`;
  writeFileSync(story.path, `---\n${front}---${text.slice(end + 4)}`, "utf8");
  story.meta.external = { ...external };
}

// --------------------------------------------------------------------------
// Labels
// --------------------------------------------------------------------------
/** Managed labels for the facets the tracker can display and filter. */
export function managedLabels(meta: d.Obj, cfg: BacklogConfig): string[] {
  const prefix = labelPrefix(cfg);
  const labels = [
    prefix,
    `${prefix}-status-${String(meta.status ?? "draft").toLowerCase()}`,
    `${prefix}-priority-${String(meta.priority ?? "should").toLowerCase()}`,
    `${prefix}-type-${String(meta.type ?? "story").toLowerCase()}`,
  ];
  if (meta.context) labels.push(`${prefix}-context-${String(meta.context).toLowerCase()}`);
  if (meta.size) labels.push(`${prefix}-size-${String(meta.size).toLowerCase()}`);
  if (meta.risk) labels.push(`${prefix}-risk-${String(meta.risk).toLowerCase()}`);
  for (const label of list(meta.labels)) {
    if (isManagedLabel(label, prefix)) continue;
    // Jira labels allow only letters, numbers and a few separators. The original label is in the machine block;
    // the sanitized one is only there to filter and search.
    labels.push(cfg.provider === "jira" ? sanitizeJiraLabel(label) : label);
  }
  return [...new Set(labels)];
}

/** The facet value from a managed label, or undefined. */
function labelFacet(labels: string[], prefix: string, facet: string): string | undefined {
  const head = `${prefix}-${facet}-`;
  return labels.find((label) => label.startsWith(head))?.slice(head.length);
}

// --------------------------------------------------------------------------
// Story ↔ issue
// --------------------------------------------------------------------------
/** The machine-readable block appended to the issue body. Jira Cloud drops HTML comments in ADF, so it gets a code
 * block there; GitHub keeps the block out of the rendered issue with an HTML comment. */
export function metaBlock(meta: d.Obj, provider: "local" | "github" | "jira"): string {
  const copy: d.Obj = { ...meta };
  delete copy.external;
  const yaml = stringifyYaml(copy, { lineWidth: 0 }).trimEnd();
  return provider === "jira"
    ? `\`\`\`kataster-story\n${yaml}\n\`\`\``
    : `<!-- kataster:story\n${yaml}\n-->`;
}

/** Renders the issue for a story. The title keeps the stable id so test titles stay findable. */
export function renderIssue(story: d.Story, cfg: BacklogConfig): IssuePayload {
  const meta = { ...story.meta };
  delete meta.external;
  return {
    title: `${d.storyId(story)}: ${String(meta.title ?? "")}`.trim(),
    body: `${story.body.trimEnd()}\n\n${metaBlock(meta, cfg.provider)}\n`,
    labels: managedLabels(story.meta, cfg),
    status: String(story.meta.status ?? "draft"),
  };
}

export interface ParsedStory {
  id: string;
  meta: d.Obj;
  body: string;
}

/**
 * Rebuilds a story from an issue. The tracker's fields win where they exist; the machine block fills the rest.
 * `fallbackId` is used for issues that were not created by Kataster and carry no `ST-NNN` in the title.
 */
export function parseIssue(
  issue: RemoteIssue,
  cfg: BacklogConfig,
  { contexts = [], fallbackId = "" }: { contexts?: string[]; fallbackId?: string } = {},
): ParsedStory {
  const match = META_RE.exec(issue.body);
  let meta: d.Obj = {};
  if (match) {
    try {
      const parsed = parseYaml(match[1] ?? match[2]);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed as d.Obj;
    } catch {
      // a broken machine block is not fatal: the title, labels and body still carry the story
    }
  }
  const prefix = labelPrefix(cfg);
  const labels = list(issue.labels);
  const body = (match ? issue.body.replace(META_RE, "") : issue.body).trim();

  const id = String(meta.id ?? ID_PREFIX_RE.exec(issue.title)?.[1] ?? fallbackId).toUpperCase();
  const title = issue.title.replace(ID_PREFIX_RE, "").trim() || String(meta.title ?? id);
  const type = labelFacet(labels, prefix, "type") ?? meta.type ?? "story";
  const contextLabel = labelFacet(labels, prefix, "context");
  const context =
    (contextLabel ? contexts.find((known) => known.toLowerCase() === contextLabel) : undefined) ??
    (typeof meta.context === "string" ? meta.context : "");
  const priority =
    (cfg.provider === "jira" ? reversePriority(issue.priority, cfg) : undefined) ??
    labelFacet(labels, prefix, "priority") ??
    meta.priority ??
    "should";
  const size = labelFacet(labels, prefix, "size")?.toUpperCase() ?? meta.size ?? null;
  const risk = labelFacet(labels, prefix, "risk") ?? meta.risk ?? null;
  const status = statusFromIssue(issue, labels, meta, cfg);
  const userLabels = cfg.provider === "jira" ? jiraUserLabels(labels, prefix, meta) : labels.filter((label) => !isManagedLabel(label, prefix));

  const clean: d.Obj = {
    ...meta,
    id,
    title,
    type,
    context,
    priority,
    size,
    risk,
    events: list(meta.events),
    sources: list(meta.sources),
    depends_on: list(meta.depends_on),
    labels: userLabels,
    status,
  };
  if (cfg.provider !== "local") {
    clean.external = { provider: cfg.provider, key: issue.key, ...(issue.url ? { url: issue.url } : {}) };
  }
  return { id, meta: orderMeta(clean, match ? meta : null), body };
}

/** Frontmatter keys in their canonical order: identity, classification, workflow, links. */
const KNOWN_KEYS = ["id", "title", "type", "context", "priority", "size", "risk", "events", "sources", "depends_on", "labels", "status"];
/** What an absent key means. A pull does not write such a default into a story that never had the key. */
const ABSENT: d.Obj = { type: "story", context: "", priority: "should", size: null, risk: null, status: "draft" };
const isAbsentValue = (key: string, value: unknown): boolean =>
  Array.isArray(value) ? value.length === 0 : key in ABSENT && value === ABSENT[key];

/**
 * Keeps every key and a stable order, so a push followed by a pull is a no-op. With a machine block (`original`),
 * its keys keep their order – including the ones the pull does not know, such as `aggregate`, `command` or `ui` –
 * and a known key it lacks is added only when the tracker gives it a non-default value. Without one (an issue
 * Kataster did not create), the full skeleton is written in the canonical order. The external reference comes last.
 */
function orderMeta(clean: d.Obj, original: d.Obj | null): d.Obj {
  const ordered: d.Obj = {};
  for (const key of original ? Object.keys(original) : []) {
    if (key !== "external") ordered[key] = clean[key];
  }
  for (const key of KNOWN_KEYS) {
    if (key in ordered) continue;
    if (key === "id" || key === "title" || !original || !isAbsentValue(key, clean[key])) ordered[key] = clean[key];
  }
  if (clean.external) ordered.external = clean.external;
  return ordered;
}

function reversePriority(priority: string | undefined, cfg: BacklogConfig): string | undefined {
  if (!priority) return undefined;
  return Object.entries(cfg.jira.priorityMap).find(([, name]) => name.toLowerCase() === priority.toLowerCase())?.[0];
}

/**
 * Jira labels are sanitized, so the original labels live in the machine block. The issue stays authoritative for
 * additions and removals: an original label survives only when its sanitized form is still on the issue, and a label
 * added in Jira is kept as it is. An empty label list is treated as "labels were not part of the fetch" and leaves the
 * story's labels alone.
 */
function jiraUserLabels(labels: string[], prefix: string, meta: d.Obj): string[] {
  const fromIssue = labels.filter((label) => !isManagedLabel(label, prefix));
  const original = list(meta.labels);
  if (!original.length) return fromIssue;
  if (!fromIssue.length) return original;
  const known = new Map(original.map((label) => [sanitizeJiraLabel(label), label]));
  return [
    ...original.filter((label) => fromIssue.includes(sanitizeJiraLabel(label))),
    ...fromIssue.filter((label) => !known.has(label)),
  ];
}

function statusFromIssue(issue: RemoteIssue, labels: string[], meta: d.Obj, cfg: BacklogConfig): string {
  const prefix = labelPrefix(cfg);
  const fromLabel = labelFacet(labels, prefix, "status");
  const known = (value: string | undefined): value is string =>
    value !== undefined && (d.STATUSES as readonly string[]).includes(value);

  if (cfg.provider === "github") {
    if (issue.state === "closed") return fromLabel === "superseded" ? "superseded" : "done";
    return known(fromLabel) ? fromLabel : known(meta.status) ? meta.status : "draft";
  }
  if (cfg.provider === "jira" && issue.status) {
    const local = Object.entries(cfg.jira.statusMap).find(([, name]) => name.toLowerCase() === issue.status!.toLowerCase())?.[0];
    if (known(local)) return local;
  }
  return known(fromLabel) ? fromLabel : known(meta.status) ? meta.status : "draft";
}

// --------------------------------------------------------------------------
// Files
// --------------------------------------------------------------------------
export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || "story";
}

export function nextStoryId(): string {
  const ids = d.loadStories().parsed.map(d.storyId).filter(Boolean);
  const max = Math.max(0, ...ids.map((id) => Number(id.slice(3)) || 0));
  return `ST-${String(max + 1).padStart(3, "0")}`;
}

export function bumpStoryId(id: string): string {
  return `ST-${String((Number(id.slice(3)) || 0) + 1).padStart(3, "0")}`;
}

/** `flowCollectionPadding: false` writes `[a, b]`, not `[ a, b ]`. */
const YAML_STYLE = { lineWidth: 0, flowCollectionPadding: false };

const isScalarList = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => item === null || typeof item !== "object");

/** A new story in the style of a hand-written one: scalar lists in flow style, the external reference as
 * `setExternal` quotes it. A push followed by a pull then changes nothing. */
function stringifyStory(meta: d.Obj, body: string): string {
  const doc = new Document(meta);
  if (isMap(doc.contents)) {
    for (const { value } of doc.contents.items) {
      if (isSeq(value) && value.items.every(isScalar)) value.flow = true;
    }
  }
  for (const key of ["key", "url"]) {
    const node = doc.getIn(["external", key], true);
    if (isScalar(node)) node.type = Scalar.QUOTE_DOUBLE;
  }
  return `---\n${doc.toString(YAML_STYLE).trimEnd()}\n---\n\n${body.trimEnd()}\n`;
}

/** The same value for a pull. The tracker has no label order, so `labels` in another order are the same. */
function sameValue(key: string, a: unknown, b: unknown): boolean {
  const comparable = (v: unknown) =>
    JSON.stringify(key === "labels" && Array.isArray(v) ? [...v].sort() : canonical(v));
  return comparable(a) === comparable(b);
}

/**
 * Changes only what differs in an existing story file. Quote style, flow or block lists, comments and key order of
 * everything else stay as the file has them, and so do the line endings.
 */
function patchStory(path: string, meta: d.Obj, body: string): void {
  const raw = readFileSync(path, "utf8");
  const text = raw.replaceAll("\r\n", "\n");
  const end = text.indexOf("\n---", 4);
  const front = text.slice(4, end);
  const rest = text.slice(end + 4);
  const doc = parseDocument(front);

  let next: string;
  if (doc.errors.length) {
    next = stringifyStory(meta, body);
  } else {
    const current: d.Obj = doc.toJS() ?? {};
    let touched = false;
    let added = false;
    for (const key of Object.keys(current)) {
      if (meta[key] === undefined) touched = doc.delete(key) || touched;
    }
    for (const [key, value] of Object.entries(meta)) {
      if (value === undefined || (key in current && sameValue(key, current[key], value))) continue;
      added ||= !(key in current);
      touched = true;
      if (isScalarList(value)) {
        const replaced = doc.get(key, true);
        const node = doc.createNode(value) as unknown as { flow?: boolean };
        node.flow = isSeq(replaced) ? Boolean(replaced.flow) : true;
        doc.set(key, node);
      } else {
        doc.set(key, value);
      }
    }
    // The external reference stays the last key.
    if (added && isMap(doc.contents)) {
      const items = doc.contents.items;
      const at = items.findIndex((pair) => String(pair.key) === "external");
      if (at !== -1) items.push(...items.splice(at, 1));
    }
    // An untouched frontmatter is not re-serialized: the library normalises unusual indentation.
    const nextFront = touched ? doc.toString(YAML_STYLE).trimEnd() : front;
    const sameBody = normalizeBody(rest) === normalizeBody(body);
    next = `---\n${nextFront}\n---${sameBody ? rest : `\n\n${body.trimEnd()}\n`}`;
  }

  if (next !== text) writeFileSync(path, raw.includes("\r\n") ? next.replaceAll("\n", "\r\n") : next, "utf8");
}

/** Writes a story file, reusing the existing path when the id is already mirrored. */
export function writeStory(id: string, meta: d.Obj, body: string, existing?: d.Story): string {
  const { external, ...rest } = meta;
  const clean: d.Obj = { ...rest, id, ...(external ? { external } : {}) };
  if (existing) {
    patchStory(existing.path, clean, body);
    return existing.path;
  }
  const path = join(d.STORIES_DIR, `${id}-${slugify(String(clean.title ?? "story"))}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, stringifyStory(clean, body), "utf8");
  return path;
}

/** Backs up a mirror story before a tracker pull overwrites it. */
export function backupStory(story: d.Story): string {
  const stamp = new Date().toISOString().replaceAll(":", "-").replace(/\..+$/, "");
  const dir = join(d.ROOT, ".kataster", "backup", "backlog", stamp);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, story.path.split(/[\\/]/).pop() ?? "story.md");
  copyFileSync(story.path, target);
  return d.rel(target);
}

/** Content hash of a story file, and the same for an issue payload. */
export function contentHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** Object keys sorted at every level, so key order and YAML style do not change a hash. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value as d.Obj).sort().map((k) => [k, canonical((value as d.Obj)[k])]));
  }
  return value;
}

/** Line endings, trailing whitespace and runs of blank lines are formatting, not content. */
const normalizeBody = (body: string): string =>
  body.replaceAll("\r\n", "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();

/**
 * Hash of a story's content: the parsed frontmatter plus the normalized body. A formatter that rewrites the YAML
 * (quote style, flow or block lists, key order) or trims whitespace does not count as a local change. A file whose
 * frontmatter does not parse falls back to the byte hash.
 */
export function storyHash(story: d.Story): string {
  try {
    const { meta, body } = d.parseFrontmatter(story.path);
    return contentHash(JSON.stringify({ meta: canonical(meta), body: normalizeBody(body) }));
  } catch {
    return legacyStoryHash(story);
  }
}

/** The byte hash sync states before 0.6.1 stored. */
function legacyStoryHash(story: d.Story): string {
  return contentHash(readFileSync(story.path, "utf8"));
}

/** Whether the story differs from the state at the last sync. A legacy byte hash still counts as a match. */
export function localChangedSince(story: d.Story, localHash: string): boolean {
  return storyHash(story) !== localHash && legacyStoryHash(story) !== localHash;
}

export function payloadHash(payload: IssuePayload): string {
  return contentHash(JSON.stringify({
    title: payload.title,
    body: payload.body,
    labels: [...payload.labels].sort(),
    status: payload.status,
  }));
}

/** The story's payload as it is represented remotely. */
export function remotePayload(issue: RemoteIssue, cfg: BacklogConfig): IssuePayload {
  const parsed = parseIssue(issue, cfg);
  return {
    title: issue.title,
    body: issue.body,
    labels: [...issue.labels].sort(),
    status: parsed.meta.status,
  };
}

// --------------------------------------------------------------------------
// Sync state (`.claude/state/backlog-sync.json`)
// --------------------------------------------------------------------------
export interface SyncEntry {
  key: string;
  url?: string;
  /** Hash of the local story file at the last successful sync. */
  localHash: string;
  /** Hash of the remote issue payload at the last successful sync (empty until the first pull). */
  remoteHash: string;
}

export interface SyncState {
  provider: string;
  updatedAt: string;
  stories: Record<string, SyncEntry>;
}

const STATE_FILE = join(d.ROOT, ".claude", "state", "backlog-sync.json");

export function readSyncState(): SyncState {
  try {
    const raw = JSON.parse(readFileSync(STATE_FILE, "utf8")) as Partial<SyncState>;
    return {
      provider: typeof raw.provider === "string" ? raw.provider : "local",
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
      stories: raw.stories !== null && typeof raw.stories === "object" ? (raw.stories as Record<string, SyncEntry>) : {},
    };
  } catch {
    return { provider: "local", updatedAt: "", stories: {} };
  }
}

export function writeSyncState(state: SyncState): void {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
}

/** The state for one provider; a provider switch starts from scratch instead of comparing unrelated hashes. */
export function readProviderState(provider: string): SyncState {
  const state = readSyncState();
  return state.provider === provider ? state : { provider, updatedAt: "", stories: {} };
}

/** Everything the sync needs from the event storming: bounded-context IDs for label round-trips. */
export function knownContexts(): string[] {
  const model = d.loadEventsModel();
  if (!model) return [];
  return ((model.bounded_contexts ?? []) as d.Obj[])
    .map((bc) => bc.id)
    .filter((id): id is string => typeof id === "string");
}

