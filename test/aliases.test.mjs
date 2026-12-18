import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { COMMANDS, OPTIONS, SHORT_OPTIONS, SUBCOMMANDS, translate } from "../src/aliases.mjs";

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(PACKAGE, "bin", "kataster.mjs");

const tempDir = () => mkdtempSync(join(tmpdir(), "aliases-"));
const kataster = (cwd, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8" });

test("translate: a command in first place", () => {
  assert.deepEqual(translate(["einrichten", "dir"]), ["init", "dir"]);
  assert.deepEqual(translate(["frag", "ST-001"]), ["q", "ST-001"]);
  assert.deepEqual(translate([]), []);
});

test("translate: a subcommand of staffellauf or run", () => {
  assert.deepEqual(translate(["staffellauf", "stand"]), ["staffellauf", "status"]);
  assert.deepEqual(translate(["run", "ausfuhr", "r1", "--ziel", "d"]), ["run", "export", "r1", "--out", "d"]);
  assert.deepEqual(translate(["frag", "stand"]), ["q", "stand"]);
});

test("translate: options, the --name=value form and -j", () => {
  assert.deepEqual(translate(["init", "--trockenlauf", "-j"]), ["init", "--dry-run", "-y"]);
  assert.deepEqual(translate(["init", "--ui-sprache=de", "--artefakte=a=b"]), ["init", "--ui-language=de", "--artifacts=a=b"]);
  assert.deepEqual(translate(["--ja", "einrichten"]), ["--yes", "einrichten"]);
});

test("translate: values and later words stay, the argument is not changed", () => {
  for (const argv of [["init", "--name", "ziel"], ["init", "sprechstunde"], ["staffellauf", "retry", "stand"], ["init", "--name=--ja"]]) {
    assert.deepEqual(translate(argv), argv);
  }
  assert.deepEqual(translate(["constructor", "toString"]), ["constructor", "toString"]);
  const argv = ["einrichten"];
  translate(argv);
  assert.deepEqual(argv, ["einrichten"]);
});

/** The template literal `const <name> = \`…\`` of a source file. */
function helpText(file, name) {
  const match = new RegExp(`const ${name} = \`((?:\\\\.|[^\`\\\\])*)\``).exec(readFileSync(join(PACKAGE, file), "utf8"));
  assert.ok(match, `${file} has no ${name}`);
  return match[1];
}

const matches = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
const missing = (words, table, known = []) => words.filter((word) => !Object.values(table).includes(word) && !known.includes(word));

test("every command, subcommand and option of the help texts has a German name", () => {
  const help = helpText("src/cli.mjs", "HELP");
  const usage = helpText(".claude/orchestrator/main.ts", "USAGE");
  const exporter = helpText(".claude/skills/metrics/export/export-run.ts", "USAGE");
  // Spelled the same in both languages.
  const same = ["--version", "--name", "--backlog", "--github-repo", "--stories", "--budget-usd", "--markdown", "--json", "--db", "--max-diff", "--repo"];
  const hint = (words) => `add a German name in src/aliases.mjs: ${words.join(", ")}`;

  const options = [help, usage, exporter].flatMap((text) => matches(text, /^ +(--[a-z-]+)/gm));
  assert.ok(options.length > 20, "the option lines were not found");
  assert.deepEqual(missing(options, OPTIONS, same), [], hint(missing(options, OPTIONS, same)));

  const commands = matches(help, /^ {2}kataster ([a-z][a-z-]*)/gm);
  assert.ok(commands.includes("init") && commands.includes("doctor"), "the usage lines were not found");
  assert.deepEqual(missing(commands, COMMANDS, ["staffellauf"]), [], hint(missing(commands, COMMANDS, ["staffellauf"])));

  const subcommands = matches(usage, /kataster staffellauf ([a-z][a-z-]*)/g);
  assert.ok(subcommands.includes("status"), "the subcommands were not found");
  assert.deepEqual(missing(subcommands, SUBCOMMANDS), [], hint(missing(subcommands, SUBCOMMANDS)));
});

test("a German name is ASCII and is no English name of the same table", () => {
  for (const table of [COMMANDS, SUBCOMMANDS, OPTIONS, SHORT_OPTIONS]) {
    for (const german of Object.keys(table)) {
      assert.match(german, /^[a-z-]+$/);
      assert.ok(!Object.values(table).includes(german), german);
    }
  }
});

test("einrichten --trockenlauf --ja is init --dry-run --yes", () => {
  const dir = tempDir();
  const english = kataster(dir, "init", "--dry-run", "--yes");
  const german = kataster(dir, "einrichten", "--trockenlauf", "--ja");
  const optionFirst = kataster(dir, "--ja", "einrichten", "--trockenlauf");
  assert.equal(english.status, 0, english.stderr);
  assert.match(english.stdout, /Dry run – nothing was written/);
  assert.equal(german.stdout, english.stdout);
  assert.equal(optionFirst.stdout, english.stdout);
  assert.deepEqual(readdirSync(dir), []);
});

test("--hilfe, --help and no arguments list the German names", () => {
  const dir = tempDir();
  const german = kataster(dir, "--hilfe").stdout;
  assert.match(german, /German names \(both work\):/);
  assert.match(german, /--dry-run +--trockenlauf/);
  assert.equal(kataster(dir, "--help").stdout, german);
  assert.equal(kataster(dir).stdout, german);
});

test("the help of a delegated command ends with a pointer to the German names", () => {
  const dir = tempDir();
  const script = join(dir, ".claude", "skills", "domain-model", "scripts", "q.ts");
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, "console.log(process.argv.slice(2).join(' '));\n");
  assert.equal(kataster(dir, "frag", "--hilfe").stdout, "--help\nGerman names work too – `kataster --help` lists them.\n");
  assert.equal(kataster(dir, "frag", "ST-001").stdout, "ST-001\n");
});
