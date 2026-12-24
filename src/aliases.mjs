/**
 * The German names of the `kataster` CLI. Every command, subcommand and option keeps its English name and has a German
 * one next to it; both work. This is the one place: `main` calls `translate` before anything is dispatched or
 * delegated, so the installed scripts only ever see the English names. An option that is spelled the same in both
 * languages (`--json`, `--repo`) has no entry.
 */

/** German → English. `staffellauf` (and its alias `run`) is the same in both and has no entry. */
export const COMMANDS = {
  einrichten: "init",
  auffrischen: "upgrade",
  sprechstunde: "doctor",
  entfusseln: "lint-story",
  frag: "q",
  ausfuhr: "export-run",
};

/** German → English, the subcommands of `kataster staffellauf`. */
export const SUBCOMMANDS = {
  stand: "status",
  antworten: "answers",
  weiter: "resume",
  nochmal: "retry",
  ausfuhr: "export",
};

/** German → English, for every command that has the option. */
export const OPTIONS = {
  "--hilfe": "--help",
  "--ja": "--yes",
  "--trockenlauf": "--dry-run",
  "--pruefen": "--check",
  "--mit-gewalt": "--force",
  "--wiederherstellen": "--restore",
  "--ohne-installation": "--no-install",
  "--altbau": "--brownfield",
  "--neubau": "--greenfield",
  "--ui-sprache": "--ui-language",
  "--artefakte": "--artifacts",
  "--jira-projekt": "--jira-project",
  "--lokale-reviews": "--local-reviews",
  "--lokale-metriken": "--local-metrics",
  "--merkmal": "--feature",
  "--hoechstens": "--max-stories",
  "--gleichzeitig": "--parallel",
  "--geschirr": "--harness",
  "--ohne-push": "--no-push",
  "--basis": "--base",
  "--ziel": "--out",
  "--sitzung": "--session",
  "--schwaerzen": "--redact",
  "--max-ausgabe": "--max-output",
  "--max-befehl": "--max-command",
  "--mit-geschirr-dateien": "--include-harness-files",
};

/** German → English, the one-letter options. */
export const SHORT_OPTIONS = { "-j": "-y" };

const lookup = (table, name) => (Object.hasOwn(table, name) ? table[name] : name);

/** The English name of a command; any other word as it is. */
export const englishCommand = (word) => lookup(COMMANDS, word);

/** An option token in English: `--name`, `--name=value` (the value stays) or a one-letter option. */
function englishOption(token) {
  if (!token.startsWith("--")) return lookup(SHORT_OPTIONS, token);
  const equals = token.indexOf("=");
  return equals < 0 ? lookup(OPTIONS, token) : `${lookup(OPTIONS, token.slice(0, equals))}${token.slice(equals)}`;
}

/**
 * The arguments in English, as a new array. Only option tokens, a command in first place and a `staffellauf` subcommand
 * in second place are translated – never a value or a later word that happens to be a German name.
 */
export function translate(argv) {
  const out = argv.map(englishOption);
  if (out.length) out[0] = englishCommand(out[0]);
  if ((out[0] === "staffellauf" || out[0] === "run") && out.length > 1) out[1] = lookup(SUBCOMMANDS, out[1]);
  return out;
}

/** The section `kataster --help` prints after the help text, one `english  german` pair per line. */
export function germanNames() {
  const section = (title, ...tables) => {
    const pairs = tables.flatMap((table) => Object.entries(table));
    const width = Math.max(...pairs.map(([, english]) => english.length));
    return [`  ${title}:`, ...pairs.map(([german, english]) => `    ${english.padEnd(width)}  ${german}`)];
  };
  return [
    "German names (both work):",
    ...section("Commands", COMMANDS),
    ...section("Subcommands of staffellauf", SUBCOMMANDS),
    ...section("Options", OPTIONS, SHORT_OPTIONS),
  ].join("\n");
}
