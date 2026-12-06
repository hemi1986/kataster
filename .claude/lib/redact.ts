/**
 * Redaction for a file that leaves the machine (the run export).
 *
 * Two layers, on purpose:
 *
 *   1. `redactor()` replaces – in every string of the document – what must not be published:
 *        secrets              known token formats, key blocks, credentials in URLs and headers, `password: "…"`
 *        environment          the value of every `NAME=value` assignment (the name stays), and the values of this
 *                             process's own variables whose name says they are secret
 *        absolute paths       the run's working directories (a path below → relative, the directory itself →
 *                             `<workdir>`), home directories (→ `~`, other users'
 *                             → `/home/<user>`), temp directories (→ `<tmp>`). A path outside these roots stays:
 *                             `/usr/bin/env` or a route like `/api/orders` identifies nobody.
 *        user names           the given names as whole words – also with digits behind them, the usual shape of
 *                             the same person's handle elsewhere (`kim`, `kim84`) – and e-mail addresses
 *        ids                  the run's own session and subagent ids, wherever a tool printed them (→ `<session>`) –
 *                             and the ids of other sessions: by pattern (`ses_…`, a UUID behind a `session`/`resume`
 *                             key or flag, a UUID that names a transcript) and those this machine holds
 *        extra                whatever the caller names (`--redact`)
 *   2. `leaks()` reads the finished document once more and reports every known secret pattern that is still there.
 *      The export refuses to write then. It is not a second redactor: a hit means the first layer missed a string.
 *
 * A replacement never looks like a secret again (`<secret:kind>`, `<redacted>`, `<env:NAME>`), so redacting twice
 * changes nothing and `leaks()` stays quiet on a redacted text.
 *
 * `harnessFiles()` does not redact. It tells the export which events are on a harness's private files (`~/.claude`,
 * OpenCode's directories) – those stay in the run without their content.
 *
 * No imports – the callers hand in the directories, the home directory, the names and the environment.
 */
export interface SecretPattern {
  kind: string;
  /** Global. A first capture group is a prefix that stays (`Bearer `, `password: `). */
  re: RegExp;
}

/** The known secret patterns – the same list replaces and, afterwards, checks. */
export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { kind: "private-key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  // before the token formats: the whole `user:password` goes, whatever the password looks like
  { kind: "url-credentials", re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@<]+:[^\s/@<]+(?=@)/g },
  { kind: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g },
  { kind: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: "openai-key", re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { kind: "slack-token", re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "stripe-key", re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { kind: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { kind: "npm-token", re: /\bnpm_[A-Za-z0-9]{36}/g },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  // a scheme followed by a token – a token has a digit, the next word of a sentence rarely has
  { kind: "authorization", re: /\b((?:Bearer|Basic)\s+)(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/g },
  // `password: "…"`, `api_key=…` – a quoted literal, or an unquoted value that has a digit (not `token: nextToken`)
  {
    kind: "assignment",
    re: /((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)\\?["']?\s*[:=]\s*)(?:\\?["'][^"'\s<\\]{6,}\\?["']|(?=[A-Za-z0-9+/_=-]*\d)[A-Za-z0-9+/_=-]{8,}(?![\w.(/+=-]))/gi,
  },
];

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f-])";

/**
 * Session ids of the harnesses that are no ids of this run – in the content of a file, in another tool's output.
 * Not every UUID: that would hit the ids in a project's test data. A first capture group is a prefix that stays.
 * The same list replaces and, afterwards, checks.
 */
export const SESSION_PATTERNS: readonly SecretPattern[] = [
  // OpenCode: the prefix says what it is
  { kind: "opencode-session", re: /\bses_[0-9A-Za-z]{16,}/g },
  // a UUID behind a key or flag that names a session: `"originSessionId": "…"`, `session_id=…`, `--resume …`
  { kind: "session-key", re: new RegExp(`((?:session|resume)[\\w-]*(?:\\\\?["'])?\\s*[:=]?\\s*(?:\\\\?["'])?)${UUID}`, "gi") },
  // a UUID that names a transcript: `<id>.jsonl`, `<id>/subagents/`
  { kind: "session-file", re: new RegExp(`(?<![0-9a-f-])${UUID}(?=\\.jsonl\\b|[/\\\\]+subagents\\b)`, "gi") },
];
const UUID_ANY = new RegExp(`(?<![0-9a-f-])${UUID}`, "gi");

export interface RedactContext {
  /** Working directories of the run – a path below one becomes relative. */
  directories: string[];
  /** Home directory of the exporting user; null when unknown. */
  home: string | null;
  /** Temp directory of the exporting machine; null when unknown. */
  tmp: string | null;
  /** User names to remove; the names in `directories` and `home` are added. */
  users: string[];
  /** Further texts the caller wants gone. */
  extra: string[];
  /** Ids of the run in its harness (session, subagent) – they also turn up inside tool output. */
  ids?: string[];
  /** Ids of other sessions this machine knows – a UUID among them goes wherever it stands. */
  sessions?: string[];
  /** The environment whose secret values must not appear. */
  env: Record<string, string | undefined>;
}

export interface Redactor {
  text(value: string): string;
  /** A JSON value with every string – keys included – redacted. */
  deep<T>(value: T): T;
  /** How often each kind of redaction happened: `secret`, `environment`, `path`, `user`, `email`, `id`, `extra`. */
  counts: Record<string, number>;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unique = (list: string[]): string[] => [...new Set(list)];

/** A user name that names nobody – replacing it would only damage the text. */
const GENERIC_USERS = new Set(["root", "user", "users", "admin", "home", "node", "ubuntu", "runner", "vscode", "codespace", "docker", "app", "dev", "build", "ci"]);
const SECRET_ENV_NAME = /TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/i;

/** The variables of `env` whose name says they hold a secret, longest value first. A plain word is not a secret. */
function secretEnv(env: Record<string, string | undefined>): [string, string][] {
  return Object.entries(env)
    .filter((e): e is [string, string] => typeof e[1] === "string" && SECRET_ENV_NAME.test(e[0]) && e[1].length >= 8 && !/^[A-Za-z]+$/.test(e[1]))
    .sort((a, b) => b[1].length - a[1].length);
}

/** The user a home directory belongs to (`/home/<name>`, `/Users/<name>`, `C:\Users\<name>`). */
function homeUser(path: string): string | null {
  return /^(?:\/(?:home|Users)\/|[A-Za-z]:\\+Users\\+)([^/\\]+)/.exec(path)?.[1] ?? null;
}

/** Where a directory name ends: not inside a longer name (`shop-old`, `shop.bak`), but before the full stop of a sentence. */
const END = "(?![\\w-]|\\.\\w)";

const HOME_UNIX = /(?<![\w.~>-])\/(home|Users)\/([^/\s"'`<>:,;)]+)/g;
const HOME_WINDOWS = /\b([A-Za-z]:)(\\+)Users\\+([^\\/\s"'`<>:,;)]+)/g;
const TMP_MAC = /(?:\/private)?\/var\/folders\/[^/\s]+\/[^/\s]+\/T(?![\w-]|\.\w)/g;
const TMP_UNIX = /(?<![\w.~>-])\/tmp(?![\w-]|\.\w)/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// the value is one shell word: up to the next blank or operator, quoted stretches included (also with an escaped
// quote, inside a JSON text) – `OPTS=-Dkey="a b"` and `LIST=["a b","c"]` go as a whole
const ENV_ASSIGNMENT = /(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]{2,}=)(?![<=])(?:\\?"[^"\n]*"|'[^'\n]*'|[^\s"'`;&|()<>])+/g;

export function redactor(ctx: RedactContext): Redactor {
  const counts: Record<string, number> = { secret: 0, environment: 0, path: 0, user: 0, email: 0, id: 0, extra: 0 };
  const directories = unique(ctx.directories.filter((d) => d.length > 1)).sort((a, b) => b.length - a.length);
  const directoryRes = directories.map((d) => new RegExp(`${escape(d)}${END}([/\\\\](?=[^\\s"'\`]))?`, "g"));
  const homeRe = ctx.home && ctx.home.length > 1 ? new RegExp(`${escape(ctx.home)}${END}`, "g") : null;
  const tmpRe = ctx.tmp && ctx.tmp.length > 1 && ctx.tmp !== "/tmp" ? new RegExp(`${escape(ctx.tmp)}${END}`, "g") : null;
  const users = unique([...ctx.users, ...[...directories, ctx.home ?? ""].map(homeUser).filter((u): u is string => u !== null)])
    .filter((u) => u.length >= 3 && !GENERIC_USERS.has(u.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  const userRes = users.map((u) => new RegExp(`(?<![A-Za-z0-9])${escape(u)}\\d*(?![A-Za-z0-9])`, "gi"));
  const extraRes = unique(ctx.extra.filter((e) => e.trim() !== "")).sort((a, b) => b.length - a.length).map((e) => new RegExp(escape(e), "gi"));
  const idRes = unique((ctx.ids ?? []).filter((id) => id.length >= 6)).sort((a, b) => b.length - a.length).map((id) => new RegExp(escape(id), "g"));
  const envValues = secretEnv(ctx.env);
  const sessions = new Set((ctx.sessions ?? []).map((s) => s.toLowerCase()));

  const text = (value: string): string => {
    let out = value;
    const swap = (re: RegExp, kind: string, to: string | ((...m: string[]) => string)): void => {
      out = out.replace(re, (...m) => {
        counts[kind] += 1;
        return typeof to === "string" ? to : to(...(m as string[]));
      });
    };
    for (const re of extraRes) swap(re, "extra", "<redacted>");
    for (const re of idRes) swap(re, "id", "<session>");
    for (const { re } of SESSION_PATTERNS) swap(re, "id", (_m, keep) => `${typeof keep === "string" ? keep : ""}<session>`);
    // not `swap`: it counts every match, and most UUIDs stay
    if (sessions.size) {
      out = out.replace(UUID_ANY, (m) => {
        if (!sessions.has(m.toLowerCase())) return m;
        counts.id += 1;
        return "<session>";
      });
    }
    for (const { kind, re } of SECRET_PATTERNS) swap(re, "secret", (_m, keep) => `${typeof keep === "string" ? keep : ""}<secret:${kind}>`);
    for (const [name, secret] of envValues) {
      if (!out.includes(secret)) continue;
      counts.environment += out.split(secret).length - 1;
      out = out.split(secret).join(`<env:${name}>`);
    }
    swap(ENV_ASSIGNMENT, "environment", (_m, name) => `${name}<redacted>`);
    for (const re of directoryRes) swap(re, "path", (_m, separator) => (typeof separator === "string" ? "" : "<workdir>"));
    if (homeRe) swap(homeRe, "path", "~");
    if (tmpRe) swap(tmpRe, "path", "<tmp>");
    swap(HOME_UNIX, "path", (_m, root) => `/${root}/<user>`);
    swap(HOME_WINDOWS, "path", (_m, drive, separator) => `${drive}${separator}Users${separator}<user>`);
    swap(TMP_MAC, "path", "<tmp>");
    swap(TMP_UNIX, "path", "<tmp>");
    swap(EMAIL, "email", "<email>");
    for (const re of userRes) swap(re, "user", "<user>");
    return out;
  };

  const deep = <T>(value: T): T => {
    if (typeof value === "string") return text(value) as T;
    if (Array.isArray(value)) return value.map((v) => deep(v)) as T;
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), deep(v)])) as T;
    }
    return value;
  };

  return { text, deep, counts };
}

const HOME_ROOT = "(?:~|\\$HOME|\\$\\{HOME\\}|/(?:home|Users)/[^/\\s\"'`]+|/root|[A-Za-z]:\\\\+Users\\\\+[^\\\\/\\s\"'`]+)";
const HARNESS_DIR = "(?:\\.claude(?:\\.json)?|\\.config[/\\\\]+opencode|\\.local[/\\\\]+(?:share|state)[/\\\\]+opencode|\\.cache[/\\\\]+opencode)";

export interface HarnessFiles {
  /** `path` is a file or directory of a harness – the value starts with it. */
  is(path: string): boolean;
  /** `text` names one somewhere – a shell command that reads or writes it. */
  mentions(text: string): boolean;
}

/**
 * The private files of the harnesses: `~/.claude` (memory, transcripts of every project, settings) and
 * `~/.claude.json`, OpenCode's data, config, state and cache directories – below any home directory, however it is
 * written (`~`, `$HOME`, `/home/<name>`, `C:\Users\<name>`) – and the directories in `roots` (where this machine
 * keeps them when a variable moved them). A project's own `.claude/` is not among them: it is project content.
 */
export function harnessFiles(roots: string[]): HarnessFiles {
  const sources = [`${HOME_ROOT}[/\\\\]+${HARNESS_DIR}(?![\\w-])`, ...unique(roots.filter((r) => r.length > 1)).map((r) => `${escape(r)}(?![\\w-])`)];
  const atStart = sources.map((s) => new RegExp(`^\\s*${s}`));
  const anywhere = sources.map((s) => new RegExp(`(?<![\\w.-])${s}`));
  return { is: (path) => atStart.some((re) => re.test(path)), mentions: (text) => anywhere.some((re) => re.test(text)) };
}

export interface Leak {
  /** The pattern that matched – never the match itself. */
  kind: string;
  /** Where: `events[12].output.text`. */
  path: string;
}

/** Every known secret pattern that is still in `value` (a JSON value), keys included. */
export function leaks(value: unknown, env: Record<string, string | undefined> = {}): Leak[] {
  const found: Leak[] = [];
  const envValues = secretEnv(env);
  const scan = (text: string, path: string): void => {
    for (const { kind, re } of SECRET_PATTERNS) if (text.search(re) >= 0) found.push({ kind, path });
    for (const { kind, re } of SESSION_PATTERNS) if (text.search(re) >= 0) found.push({ kind, path });
    for (const [name, secret] of envValues) if (text.includes(secret)) found.push({ kind: `environment variable ${name}`, path });
  };
  const walk = (v: unknown, path: string): void => {
    if (typeof v === "string") scan(v, path);
    else if (Array.isArray(v)) v.forEach((item, i) => walk(item, `${path}[${i}]`));
    else if (v !== null && typeof v === "object") {
      for (const [k, item] of Object.entries(v)) {
        // a key that is itself a hit is not repeated in the report
        const before = found.length;
        scan(k, `${path || "(root)"} (a key)`);
        walk(item, `${path}${path ? "." : ""}${found.length > before ? "<key>" : k}`);
      }
    }
  };
  walk(value, "");
  return found;
}
